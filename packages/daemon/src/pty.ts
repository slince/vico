// @vico/daemon - 远端 pty 处理器：把 wire 字节流接到本机 pty

import { TerminalSessionManager } from '@vico/terminal';
import type { TerminalFollower } from '@vico/terminal';
import {
  parsePtyInputStreamId,
  ptyExitStreamId,
  ptyOutputStreamId,
  WireRpcError,
  WIRE_METHODS,
} from '@vico/wire';
import type {
  PtyAttachParams,
  PtyAttachResult,
  PtyResizeParams,
  PtySessionParams,
  WireChannel,
  WireHandler,
  WireStream,
} from '@vico/wire';

import type { PathWhitelist } from './whitelist.js';

/** 构造 pty 处理器的参数。 */
export interface PtyHandlerOptions {
  /** 终端会话管理器（进程级复用，pty 生命周期全在它手里） */
  manager: TerminalSessionManager;
  /** 路径白名单：`cwd` 必须落在允许的根内 */
  whitelist: PathWhitelist;
}

/**
 * pty 处理器集合。
 *
 * 处理器本身只认 `sid`；「帧怎么走」被收敛到这里的流命名约定：
 * - 输出 `pty.out:<sid>:<gen>`：执行侧开、调用方收，`gen` 每次 attach 自增；
 * - 输入 `pty.in:<sid>`：调用方开、执行侧收；
 * - 退出 `pty.exit:<sid>:<gen>`：一次性，一个 JSON 块 `{ code, message? }`。
 *
 * 为什么退出走独立流：终端字节流必须保持「原样透传」，把退出码塞进去就得做转义或
 * 保留前缀；而 wire 又没有独立通知帧。开一条只写一块的流最省事，顺序也由传输保证。
 */
export interface PtyHandlers {
  /** 交给 `connectWire` 的方法表 */
  handlers: Record<string, WireHandler>;
  /** 通道建立后调用：绑定 `pty.in` 监听并允许开输出流 */
  bind(channel: WireChannel): void;
  /** 通道断开后调用：丢弃输出流引用；pty 进程不杀，留给空闲回收 */
  unbind(): void;
  /** 进程退出时调用：销毁全部 pty 会话 */
  dispose(): void;
}

/** 一个会话当前的输出流（每次 attach 换一代） */
interface OutputLink {
  gen: number;
  stream: WireStream;
  follower: TerminalFollower;
}

/**
 * 构建 pty 处理器。
 *
 * 与 `createExecHandlers` 同一个风格：只做「过白名单、调本机能力、翻译错误」，
 * 不猜调用方意图。
 *
 * @param options - 处理器参数
 * @returns 处理器表 + 生命周期钩子
 */
export function createPtyHandlers(options: PtyHandlerOptions): PtyHandlers {
  let channel: WireChannel | undefined;
  /** `sid → 当前输出流`，断开或重 attach 时被替换 */
  const links = new Map<string, OutputLink>();
  /** `sid → 最新代次`；重连后 gen 继续自增，旧流自然作废 */
  const gens = new Map<string, number>();

  /** 取当前通道；未连上时这是调用方的问题（它应该在离线时拒绝） */
  function requireChannel(): WireChannel {
    if (!channel) {
      throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'daemon is not connected' });
    }
    return channel;
  }

  /** 结束并忘掉某个会话的输出流（不影响 pty 进程） */
  function release(sid: string): void {
    const link = links.get(sid);
    if (!link) return;
    links.delete(sid);
    try {
      link.stream.end();
    } catch {
      // 流已随通道关闭，end 抛不抛都无所谓
    }
  }

  /**
   * 发一次性退出流。
   *
   * 失败只影响「退出原因」的展示，不能让 daemon 崩溃，所以整体吞掉错误。
   */
  async function sendExit(sid: string, gen: number, code: number, message?: string): Promise<void> {
    const active = channel;
    if (!active || active.closed) return;

    try {
      const stream = active.openStream({ id: ptyExitStreamId(sid, gen) });
      await stream.write(JSON.stringify(message ? { code, message } : { code }));
      stream.end();
    } catch {
      // 通道已经不可用，退出原因无处可送
    }
  }

  const handlers: Record<string, WireHandler> = {
    [WIRE_METHODS.ptyAttach]: async (params): Promise<PtyAttachResult> => {
      const input = params as PtyAttachParams;
      const active = requireChannel();

      // cwd 缺失时交给会话用 homedir；给了就必须过白名单
      const cwd = input.cwd ? options.whitelist.resolve(input.cwd) : undefined;

      const session = options.manager.createSession(input.sid);
      const gen = (gens.get(input.sid) ?? 0) + 1;
      gens.set(input.sid, gen);

      // 单 attach 语义：新连接顶掉旧的输出流，旧 gen 立即作废
      release(input.sid);

      const stream = active.openStream({ id: ptyOutputStreamId(input.sid, gen) });

      const follower: TerminalFollower = {
        onOutput: (data) => stream.write(data),
        onExit: async (code, message) => {
          // 先送退出原因，再结束输出流，保证调用方拿到 code 再看到流结束
          await sendExit(input.sid, gen, code, message);
          if (links.get(input.sid)?.gen === gen) links.delete(input.sid);
          try {
            stream.end();
          } catch {
            // 通道已断
          }
        },
      };

      const result = session.attach(follower, {
        ...(cwd ? { cwd } : {}),
        ...(input.cols !== undefined ? { cols: input.cols } : {}),
        ...(input.rows !== undefined ? { rows: input.rows } : {}),
      });

      if (!result) {
        // spawn 失败：把输出流收掉，把原因告诉调用方
        stream.end();
        throw new WireRpcError({ code: 'INTERNAL', message: 'failed to spawn shell' });
      }

      links.set(input.sid, { gen, stream, follower });

      return {
        sid: input.sid,
        snapshot: result.snapshot,
        gen,
        cols: result.cols,
        rows: result.rows,
        created: result.created,
      };
    },

    [WIRE_METHODS.ptyResize]: async (params) => {
      const input = params as PtyResizeParams;
      options.manager.getSession(input.sid)?.resize(input.cols, input.rows);
      return { ok: true };
    },

    [WIRE_METHODS.ptyDetach]: async (params) => {
      const { sid } = params as PtySessionParams;
      const link = links.get(sid);
      if (link) options.manager.getSession(sid)?.detach(link.follower);
      release(sid);
      return { ok: true };
    },

    [WIRE_METHODS.ptyClose]: async (params) => {
      const { sid } = params as PtySessionParams;
      // destroy 会回调 onExit，由它把退出流与输出流收尾
      options.manager.destroySession(sid);
      release(sid);
      return { ok: true };
    },
  };

  return {
    handlers,

    bind(next: WireChannel): void {
      channel = next;

      // 输入方向：调用方开的 `pty.in:<sid>`，块到手就灌给 pty
      next.onStream((event) => {
        const sid = parsePtyInputStreamId(event.id);
        if (!sid || event.type !== 'chunk') return;
        options.manager.getSession(sid)?.input(event.chunk);
      });

      next.onClose(() => {
        if (channel === next) channel = undefined;
        // 通道没了，输出流全部作废；pty 保留，重连后重新 attach 即可回放
        for (const sid of [...links.keys()]) {
          const link = links.get(sid);
          if (link) options.manager.getSession(sid)?.detach(link.follower);
          links.delete(sid);
        }
      });
    },

    unbind(): void {
      channel = undefined;
      for (const sid of [...links.keys()]) release(sid);
    },

    dispose(): void {
      channel = undefined;
      links.clear();
      options.manager.destroyAll();
    },
  };
}
