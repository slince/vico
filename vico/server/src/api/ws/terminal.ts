/**
 * Web 终端 API — 会话工作目录的交互式终端。
 *
 * 两个分支，对浏览器完全是同一套帧：
 * - **本机**：pty 跑在 server 进程里（`@vico/terminal` 的 `TerminalSessionManager`），
 *   会话按 `${threadId}:${terminalId}` 保活、重连回放屏幕；
 * - **远端**：会话绑定了 `executionEnvId` 时，pty 跑在那台机器的 daemon 里，本进程只做
 *   代理（`RemoteTerminal`），自身不存终端状态。
 *
 * 浏览器收到的帧：
 * - `{"type":"snapshot","data":...}`：完整屏幕，收到后先 `reset()` 再写；
 * - 二进制：增量输出（原样透传）；
 * - `{"type":"exit","code":...,"message"?:...}`：进程退出，`message` 是给用户看的原因。
 */
import { existsSync } from 'node:fs';

import { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';

import type { TerminalFollower } from '@vico/terminal';

import type { Variables } from '../../index.js';
import { getContainer } from '../../container.js';
import { getThreadExecutionEnvId, getThreadWorkspace } from '../../lib/workspace.js';
import { RemoteTerminal } from '../../services/terminal/remote-terminal.js';

/** upgradeWebSocket 助手类型（@hono/node-server 导出，底层为 hono/ws 的 UpgradeWebSocket） */
type UpgradeWebSocketFn = UpgradeWebSocket;

/** 浏览器侧控制消息（只有合法 JSON 且带 type 才算控制帧，其余都是原始输入） */
interface TerminalControl {
  type: 'resize';
  cols: number;
  rows: number;
}

/**
 * 尝试把一段文本当成控制帧解析。
 *
 * 终端输入绝大多数是普通按键，解析失败一律按原始输入处理——不能因为用户敲了个
 * `{` 就把后面的字吞掉。
 */
function parseControl(data: string): TerminalControl | undefined {
  if (!data.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(data) as Partial<TerminalControl>;
    if (
      parsed.type === 'resize' &&
      typeof parsed.cols === 'number' &&
      typeof parsed.rows === 'number'
    ) {
      return { type: 'resize', cols: parsed.cols, rows: parsed.rows };
    }
  } catch {
    // 不是 JSON
  }
  return undefined;
}

/** 只依赖 send 的 socket 形状（与 hono 的 WSContext 兼容） */
type SocketLike = {
  send(source: string | ArrayBuffer | Uint8Array<ArrayBuffer>): void;
  close(): void;
};

/** 安全发送：socket 可能在异步路径里已经关了；二进制按帧发（不 base64） */
function safeSend(ws: SocketLike, data: string | Uint8Array): void {
  try {
    ws.send(typeof data === 'string' ? data : new Uint8Array(data));
  } catch {
    // 已关闭
  }
}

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

      const sessionKey = `${threadId}:${terminalId}`;
      const sessionManager = getContainer().get('terminalSessionManager');

      /** 远端代理；有值说明这个连接走远端分支 */
      let remote: RemoteTerminal | undefined;

      /** 本机分支的 follower；detach 需要同一个对象 */
      let localFollower: TerminalFollower | undefined;

      /** 进程退出：告诉前端原因后关闭连接 */
      const sendExit = (ws: SocketLike, code: number, message?: string) => {
        safeSend(ws, JSON.stringify({ type: 'exit', code, ...(message ? { message } : {}) }));
        ws.close();
      };

      return {
        /** 连接建立：按会话的执行环境选分支 */
        async onOpen(_evt, ws) {
          const cwd = await getThreadWorkspace(threadId);
          // 会话未绑定工作区时不允许开终端（否则 shell 会落到进程 homedir，语义不明）
          if (!cwd) {
            sendExit(ws, -1, '会话尚未绑定工作区，请先选择目录再打开终端。');
            return;
          }

          const envId = await getThreadExecutionEnvId(threadId);

          if (envId) {
            const hub = getContainer().get('execHub');
            const channel = hub.channelOf(envId);
            if (!channel) {
              sendExit(ws, -1, `执行环境不在线：${envId}。请确认那台机器上的 Vico 已启动。`);
              return;
            }
            const env = hub.envOf(envId);
            if (!env?.capabilities.includes('pty')) {
              sendExit(ws, -1, `执行环境「${env?.name ?? envId}」没有终端能力（版本过旧？）。`);
              return;
            }

            try {
              remote = await RemoteTerminal.open({
                channel,
                sid: sessionKey,
                cwd,
                events: {
                  onSnapshot: (snapshot) =>
                    safeSend(ws, JSON.stringify({ type: 'snapshot', data: snapshot })),
                  onOutput: (chunk) => safeSend(ws, chunk),
                  onExit: (code, message) => sendExit(ws, code, message),
                  onClosed: () => ws.close(),
                },
              });
            } catch (error) {
              sendExit(ws, -1, error instanceof Error ? error.message : String(error));
            }
            return;
          }

          // 本机分支：路径必须在本机存在，否则 shell 只会给一句难懂的 spawn 失败
          if (!existsSync(cwd)) {
            sendExit(
              ws,
              -1,
              `工作区路径在本机不存在：${cwd}\n可能绑定了另一台机器的目录，请重新选择工作区或切换执行环境。`,
            );
            return;
          }

          const session = sessionManager.createSession(sessionKey);
          localFollower = {
            onOutput: (data) => safeSend(ws, data),
            onExit: (code, message) => sendExit(ws, code, message),
          };

          const result = session.attach(localFollower, { cwd });
          if (!result) {
            localFollower = undefined;
            ws.close();
            return;
          }
          safeSend(ws, JSON.stringify({ type: 'snapshot', data: result.snapshot }));
        },

        /** 接收消息：控制帧交给 resize，其余一律当输入 */
        onMessage(evt) {
          const raw = typeof evt.data === 'string' ? evt.data : undefined;

          if (raw === undefined) {
            // 二进制输入（少见）：直接灌给会话
            const bytes = new Uint8Array(evt.data as ArrayBuffer);
            if (remote) void remote.write(new TextDecoder().decode(bytes));
            else sessionManager.getSession(sessionKey)?.input(bytes);
            return;
          }

          const control = parseControl(raw);
          if (control) {
            if (remote) void remote.resize(control.cols, control.rows);
            else sessionManager.getSession(sessionKey)?.resize(control.cols, control.rows);
            return;
          }

          if (remote) void remote.write(raw);
          else sessionManager.getSession(sessionKey)?.input(raw);
        },

        /** 连接关闭：本机保留进程（保活），远端通知执行侧 detach */
        onClose() {
          if (remote) {
            remote.detach();
            remote = undefined;
            return;
          }
          if (localFollower) {
            sessionManager.getSession(sessionKey)?.detach(localFollower);
            localFollower = undefined;
          }
        },
      };
    }),
  );
}
