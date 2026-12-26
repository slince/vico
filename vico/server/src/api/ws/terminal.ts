/**
 * Web 终端 API — 基于 xterm(headless) + pty 的线程工作目录终端。
 *
 * 通过 WebSocket（@hono/node-server 的 upgradeWebSocket + ws）建立连接。
 * 会话维护（pty 保活、屏幕回放、空闲回收）收敛在 @vico/terminal 的
 * TerminalSessionManager；本文件只做路由注册、sessionKey 拼接与 workspace 解析，
 * 把连接事件转发给会话句柄。
 */
import { existsSync } from 'node:fs';
import { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';

import type { Variables } from '../../index.js';
import { getContainer } from '../../container.js';
import { getThreadWorkspace } from '../../lib/workspace.js';

/** upgradeWebSocket 助手类型（@hono/node-server 导出，底层为 hono/ws 的 UpgradeWebSocket） */
type UpgradeWebSocketFn = UpgradeWebSocket;

/**
 * 注册终端 WebSocket 路由。
 *
 * 终端路由需要 `upgradeWebSocket`（由 @hono/node-server 提供），故不在
 * `api/router.ts` 的 registerRoutes 中注册，而由 `app.ts` 的 createApp 调用。
 *
 * @param app - Hono 应用实例
 * @param upgradeWebSocket - @hono/node-server 提供的升级助手
 */
export function terminalRoutes(
  app: Hono<{ Variables: Variables }>,
  upgradeWebSocket: UpgradeWebSocketFn,
) {
  app.get(
    '/api/v1/threads/:threadId/terminal/:terminalId',
    upgradeWebSocket((c) => {
      const threadId = c.req.param('threadId');
      const terminalId = c.req.param('terminalId');
      // 路由模式保证参数存在，类型上仍可能 undefined，兜底直接关闭连接
      if (!threadId || !terminalId) {
        return {
          onOpen(_evt, ws) {
            ws.close();
          },
        };
      }

      const sessionManager = getContainer().get('terminalSessionManager');
      // sessionKey 由调用方拼接，管理器只认不透明 key
      const session = sessionManager.createSession(`${threadId}:${terminalId}`);

      return {
        /** 连接建立：解析工作目录并 attach（复用回放或派生 shell）；spawn 失败则关闭 */
        async onOpen(_evt, ws) {
          const cwd = await getThreadWorkspace(threadId);
          // 会话未绑定工作区时不允许开终端（否则 shell 会落到进程 homedir，语义不明）
          if (!cwd) {
            ws.send(JSON.stringify({ type: 'exit', data: 'workspace not bound' }));
            ws.close();
            return;
          }
          // 路径可能绑到了远端机器的目录（终端只在 master 跑），直接派生 shell 只会拿到
          // 一句难懂的 spawn 失败，这里提前说清楚
          if (!existsSync(cwd)) {
            ws.send(
              JSON.stringify({
                type: 'exit',
                data: `工作区路径在本机不存在：${cwd}\n可能是切到远端执行环境时绑定了那台机器的目录，请重新选择工作区。`,
              }),
            );
            ws.close();
            return;
          }
          const ok = session.attach(ws, { cwd });
          if (!ok) ws.close();
        },

        /** 接收消息：resize JSON 或原始输入，交给会话处理 */
        onMessage(evt) {
          session.handleMessage(String(evt.data));
        },

        /** 连接关闭：仅移除该连接，不终止进程（保活） */
        onClose(_evt, ws) {
          session.detach(ws);
        },
      };
    }),
  );
}
