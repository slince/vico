import {writeFileSync} from 'node:fs';
import {serve} from '@hono/node-server';
import {bootstrap} from './bootstrap.js';
import {app, wss} from './app.js';
import {getContainer} from './container.js';
import {startScheduler} from './scheduled/scheduler.js';

// better-auth 会话用户/会话对象（getAuth 返回 any，类型随 auth 实现演进，这里保持宽松）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Variables = {
  user: any;
  session: any;
  /**
   * 执行通道已鉴权的设备身份（仅 `/api/v1/exec/channel` 写入）。
   *
   * 这条路径不用 cookie，由设备 token 鉴权中间件写入，写法与 user/session 一致保持宽松。
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  execPeer?: any;
};

async function main() {
  // 装配 framework 依赖（boot）+ 应用层初始化（迁移/seed/建表/清理定时器）
  await bootstrap();

  const container = getContainer();
  const logger = container.get('logger');
  const serverConfig = container.getConfig('server');

  // 定时任务调度器（进程内轮询，30s 一次）
  startScheduler(logger);

  // 优雅退出：stdio 型 MCP server 是本进程 fork 出来的子进程，父进程被信号杀掉时
  // 它们不会自动回收，会残留成孤儿进程。这里显式关池再退出。
  // （`@vico/di` 没有 shutdown 钩子，所以清理点放在进程入口，而不是容器生命周期）
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    try {
      await container.get('mcp')?.close();
    } catch (e) {
      logger.warn({ err: e }, 'Failed to close MCP client pool');
    }
    // 主动断开所有执行环境：daemon 收到关闭帧后会走退避重连，重启期间不会空转
    try {
      container.get('execHub').closeAll();
    } catch (e) {
      logger.warn({ err: e }, 'Failed to close execution hub');
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  // 监听地址与端口：桌面壳通过 VICO_HOST / VICO_PORT 注入，未注入时沿用配置文件（web 版行为不变）
  const hostname = process.env.VICO_HOST?.trim() || '0.0.0.0';
  const envPort = process.env.VICO_PORT?.trim() ? Number(process.env.VICO_PORT) : undefined;
  const port = Number.isFinite(envPort) ? (envPort as number) : serverConfig.port;

  // websocket.server 注入 wss：@hono/node-server 在 HTTP upgrade 时把连接交给 WebSocketServer 处理
  serve({
    fetch: app.fetch,
    port,
    hostname,
    websocket: { server: wss }
  }, (info) => {
    logger.info({ port: info.port, hostname, deployMode: serverConfig.deploy_mode }, 'Server started');

    // 回写真实端口：VICO_PORT=0 时由系统分配，桌面壳靠这个文件拿到实际端口
    const portFile = process.env.VICO_PORT_FILE?.trim();
    if (portFile) {
      writeFileSync(portFile, String(info.port), 'utf-8');
    }
  });
}

// 进程级兜底：单个请求/流里的游离 promise 拒绝不应带走整个服务（多会话并行下尤其致命）。
// 只记录不退出，日志带栈信息以便定位真正的归属方——兜底不是修复，正常路径不该走到这里。
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (process kept alive)', reason);
});
// 同步异常则说明进程状态已不可信，仍按默认语义退出，只把日志做得比默认崩溃更清楚
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception, exiting', err);
  process.exit(1);
});

main().catch((err) => {
  // bootstrap 失败时容器 logger 可能不可用，直接打印原始错误
  console.error('Server failed to start', err);
  process.exit(1);
});
