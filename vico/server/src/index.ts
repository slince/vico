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
};

async function main() {
  // 装配 framework 依赖（boot）+ 应用层初始化（迁移/seed/建表/清理定时器）
  await bootstrap();

  const container = getContainer();
  const logger = container.get('logger');
  const serverConfig = container.getConfig('server');

  // 定时任务调度器（进程内轮询，30s 一次）
  startScheduler(logger);

  // websocket.server 注入 wss：@hono/node-server 在 HTTP upgrade 时把连接交给 WebSocketServer 处理
  serve({
    fetch: app.fetch,
    port: serverConfig.port,
    hostname: '0.0.0.0',
    websocket: { server: wss }
  }, (info) => {
    logger.info({ port: info.port, deployMode: serverConfig.deploy_mode }, 'Server started');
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
