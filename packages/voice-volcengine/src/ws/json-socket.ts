/**
 * 火山 WS 协议用的小工具。
 *
 * 新一版豆包语音（2026 年起）的 WS 接口是**纯 JSON 文本帧**，
 * 不再是早期那套「4 字节 header + 二进制载荷」的 openspeech 私有帧格式。
 * 因此这里只需要一个能收发 JSON、支持「等某个事件」的轻量封装，
 * 不需要任何二进制编解码。
 */
import WebSocket from 'ws';
import { VoiceCapabilityError } from '@vico/voice';

/** 一条下行事件（字段随事件类型不同，统一按宽松结构处理） */
export type VolcEvent = Record<string, unknown> & {type?: string; event?: string};

export class JsonSocket {
  private readonly socket: WebSocket;
  private readonly handlers = new Set<(event: VolcEvent) => void>();
  private closed = false;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data: WebSocket.RawData) => {
      const text = typeof data === 'string' ? data : data.toString();
      let parsed: VolcEvent;
      try {
        parsed = JSON.parse(text) as VolcEvent;
      } catch {
        return; // 心跳等非 JSON 帧直接忽略
      }
      for (const handler of [...this.handlers]) handler(parsed);
    });
    socket.on('close', () => {
      this.closed = true;
    });
  }

  /**
   * 建立连接。
   *
   * @throws {VoiceCapabilityError} 握手失败或超时
   */
  static open(url: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<JsonSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, {headers});
      const timer = setTimeout(() => {
        socket.terminate();
        reject(new VoiceCapabilityError('火山 WS 连接超时', 'upstream_error'));
      }, timeoutMs);

      socket.once('open', () => {
        clearTimeout(timer);
        resolve(new JsonSocket(socket));
      });
      socket.once('error', (err: Error) => {
        clearTimeout(timer);
        reject(new VoiceCapabilityError(`火山 WS 连接失败：${err.message}`, 'upstream_error'));
      });
      // 401/403 之类会被 ws 报成 unexpected-response，这里补一条可读信息
      socket.once('unexpected-response', (_req, res) => {
        clearTimeout(timer);
        reject(
          new VoiceCapabilityError(
            `火山 WS 握手被拒绝（HTTP ${res.statusCode}）：请检查 API Key 是否有效、是否开通了对应模型`,
            'upstream_error',
          ),
        );
      });
    });
  }

  get isClosed(): boolean {
    return this.closed || this.socket.readyState !== WebSocket.OPEN;
  }

  /** 订阅所有下行事件，返回取消订阅函数 */
  onMessage(handler: (event: VolcEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** 发送一条 JSON 事件 */
  send(payload: unknown): void {
    if (this.isClosed) {
      throw new VoiceCapabilityError('火山 WS 连接已关闭', 'upstream_error');
    }
    this.socket.send(JSON.stringify(payload));
  }

  /**
   * 等到满足条件的第一个事件。
   *
   * @throws {VoiceCapabilityError} 超时，或先收到 `error` / `session.failed`
   */
  waitFor(
    predicate: (event: VolcEvent) => boolean,
    timeoutMs: number,
    label = '期望的事件',
  ): Promise<VolcEvent> {
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        this.handlers.delete(wrapped);
      };
      const wrapped = (event: VolcEvent): void => {
        if (event.type === 'error' || event.type === 'session.failed') {
          cleanup();
          reject(new VoiceCapabilityError(describeError(event), 'upstream_error'));
          return;
        }
        if (event.event === 'error' || event.event === 'session.failed') {
          cleanup();
          reject(new VoiceCapabilityError(describeError(event), 'upstream_error'));
          return;
        }
        if (!predicate(event)) return;
        cleanup();
        resolve(event);
      };
      const timer = setTimeout(() => {
        this.handlers.delete(wrapped);
        reject(new VoiceCapabilityError(`等待「${label}」超时`, 'upstream_error'));
      }, timeoutMs);
      this.handlers.add(wrapped);
    });
  }

  close(): void {
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      this.socket.terminate();
    }
  }
}

/** 把火山的错误事件翻译成一句人话 */
export function describeError(event: VolcEvent): string {
  const error = event.error as {code?: string; message?: string} | undefined;
  if (error?.message) return `火山语音错误（${error.code ?? 'unknown'}）：${error.message}`;
  return `火山语音错误：${JSON.stringify(event).slice(0, 200)}`;
}

/** 生成事件 ID（火山用于关联请求与错误） */
export function eventId(): string {
  return globalThis.crypto.randomUUID();
}
