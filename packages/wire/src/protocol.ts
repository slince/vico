// @vico/wire - 协议层：帧定义、方法名、错误码与协议版本

/**
 * 当前协议版本。
 *
 * 每次新增/改动帧结构都要 +1。握手时双方版本必须**完全相等**，否则下发
 * `PROTOCOL_VERSION` 错误并关闭连接——不允许「连上了但每条请求都失败」这种
 * 半死状态，那样只会让排障变成猜谜。
 *
 * 不做区间协商、不保留旧版兼容：这是新产品，master 与 daemon 一起升级，没有
 * 长期共存的旧端。真需要灰度时再引入协商，比现在预留一套用不上的规则干净。
 *
 * 版本历史：
 * - 1：`req` / `res` 一问一答（`bash.exec`、`fs.*`），非流式；握手不校验版本。
 * - 2：握手校验版本。
 * - 3：新增二进制车道（大块内容不走 base64）。
 * - 4：字节流加累计 ack，给流补上背压。
 * - 5：流与 `req` 解耦成独立帧 `stream-*`，可双向、可多路、不占调用槽。
 */
export const PROTOCOL_VERSION = 5;

/** 通道角色：`daemon` 长期驻留并可被反向调用，`client` 为临时连接。 */
export type WireRole = 'daemon' | 'client';

/**
 * 环境描述。
 *
 * daemon 在 `hello` 里上报；hub 侧据此展示环境列表并把执行侧信息注入提示词。
 */
export interface EnvInfo {
  /** 环境标识，全局唯一（同一台机器同一份安装算一个环境） */
  envId: string;
  /** 展示名，如「我的 MacBook Pro」 */
  name: string;
  /** 平台标识，如 `darwin` / `linux` */
  platform: string;
  /** 家目录绝对路径 */
  home: string;
  /** 允许执行的工作区根目录绝对路径，执行侧白名单以它为界 */
  workspaceRoot: string;
  /** 能力清单，取值见 {@link ENV_CAPABILITY} */
  capabilities: string[];
  /** 执行端版本号，仅用于展示与排障 */
  version: string;
}

/**
 * 能力标识常量。
 *
 * daemon 在 `hello.env.capabilities` 里上报自己实际提供的能力，上层据此决定
 * 要不要露出对应入口（例如没有 `pty` 就不显示「在远端开终端」）。**声明能力不等于
 * 协议版本**：同一版协议下，不同 daemon 可以只实现一部分能力。
 */
export const ENV_CAPABILITY = {
  bash: 'bash',
  fs: 'fs',
  /** 远端 pty 会话（交互式终端）：能开 `pty.*` 并跑 `pty.in/pty.out` 字节流 */
  pty: 'pty',
} as const;

/**
 * 错误码。
 *
 * 必须能区分到「上层能给出有意义提示」的粒度——笼统的 `INTERNAL` 只会让模型
 * 和用户都看不懂发生了什么。
 */
export type WireErrorCode =
  /** 路径越出执行侧工作区白名单 */
  | 'OUTSIDE_WORKSPACE'
  /** 文件 / 目录不存在 */
  | 'NOT_FOUND'
  /** 命令超时被强杀 */
  | 'TIMEOUT'
  /** 被执行侧策略拦截 */
  | 'BLOCKED'
  /** 操作系统拒绝访问（EACCES / EPERM） */
  | 'PERMISSION_DENIED'
  /** 收到 cancel 主动中断 */
  | 'CANCELLED'
  /** token 无效或已吊销 */
  | 'UNAUTHORIZED'
  /** 目标环境没有活连接 */
  | 'ENV_OFFLINE'
  /** 请求超时（对端没在约定时间内响应） */
  | 'RPC_TIMEOUT'
  /** 协议版本不兼容 */
  | 'PROTOCOL_VERSION'
  /** 未注册的方法 */
  | 'UNKNOWN_METHOD'
  /** 其余 */
  | 'INTERNAL';

/** 错误载荷。 */
export interface WireError {
  code: WireErrorCode;
  message: string;
}

/**
 * 一块流内容：文本或字节。
 *
 * 文本块内联在 `stream-chunk` 帧里；字节块本体走**二进制车道**（紧随其后的那条
 * 二进制消息），`stream-chunk` 只带长度。两条车道天然分开，内容因此不需要 base64。
 */
export type StreamChunk = string | Uint8Array;

/**
 * 帧定义。握手之后两端完全对称，都可能发 `req`。
 *
 * 字节流：`stream-open` / `stream-chunk` / `stream-end` 组成**一条单向字节流**，
 * `stream-ack` 反向回确认。流名（`id`）由发起方自己决定，与 `req` / `res` 无关
 * ——两端都能开流，一条连接上可以同时有多条，方向各自独立。文本块内联；字节块
 * 的 `stream-chunk` 只声明 `len`，本体是紧随其后的一条二进制消息（顺序由传输
 * 保证，所以内容里不需要再带 id）。
 *
 * 背压：接收方每消费完一块回一条 `stream-ack`（**累计**字节），发送方在未确认
 * 字节达到窗口时挂起 `write`，压力自然传导到生产侧（暂停读子进程等）。
 */
export type Frame =
  | { t: 'hello'; role: WireRole; version: number; token?: string; env?: EnvInfo }
  | { t: 'hello-ok'; envId: string; version: number }
  | { t: 'hello-error'; error: WireError }
  | { t: 'req'; id: string; method: string; params: unknown }
  | { t: 'stream-open'; id: string; bytes?: number }
  | { t: 'stream-chunk'; id: string; len: number }
  | { t: 'stream-chunk'; id: string; text: string }
  | { t: 'stream-end'; id: string }
  | { t: 'stream-ack'; id: string; bytes: number }
  | { t: 'res'; id: string; ok: true; result: unknown }
  | { t: 'res'; id: string; ok: false; error: WireError }
  | { t: 'ping' }
  | { t: 'pong' };

/**
 * 方法名常量。
 *
 * 集中定义避免双端各写一份字符串，改名字时编译器能帮上忙。
 */
export const WIRE_METHODS = {
  bashExec: 'bash.exec',
  bashCancel: 'bash.cancel',
  fsReadFile: 'fs.readFile',
  fsReadText: 'fs.readText',
  fsWriteFile: 'fs.writeFile',
  fsReadDir: 'fs.readDir',
  fsMkdir: 'fs.mkdir',
  fsExists: 'fs.exists',
  fsStat: 'fs.stat',
  fsUnlink: 'fs.unlink',
  envInfo: 'env.info',
  ptyAttach: 'pty.attach',
  ptyDetach: 'pty.detach',
  ptyResize: 'pty.resize',
  ptyClose: 'pty.close',
} as const;

/** 方法名类型。 */
export type WireMethod = (typeof WIRE_METHODS)[keyof typeof WIRE_METHODS];

// ── 方法入参 / 出参 ──

/** `bash.exec` 入参。cwd 缺失时由执行侧用其默认工作区。 */
export interface BashExecParams {
  cmd: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

/** `bash.exec` 出参。 */
export interface BashExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut?: boolean;
  /** 被 `bash.cancel` 主动中断 */
  cancelled?: boolean;
  /** 调用侧判定截断时回填 */
  truncated?: boolean;
  /** 完整输出落在执行侧的路径（仅截断时出现） */
  overflowPath?: string;
}

/** `bash.cancel` 入参。 */
export interface BashCancelParams {
  /** 要取消的 `bash.exec` 调用 id */
  id: string;
}

/** `fs.readFile` 出参。 */
export interface FsReadFileResult {
  dataBase64: string;
}

/** `fs.readText` 出参。 */
export interface FsReadTextResult {
  text: string;
}

/** `fs.writeFile` 入参：文本与二进制二选一。 */
export interface FsWriteFileParams {
  path: string;
  text?: string;
  dataBase64?: string;
}

/** 目录条目，与 `@vico/fs` 的 `DirEntry` 同构。 */
export interface FsDirEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

/** 路径元数据，与 `@vico/fs` 的 `FileStat` 同构。 */
export interface FsStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  size: number;
  mtimeMs: number;
}

// ── 远端 pty 会话 ──

/**
 * `pty.attach` 入参。
 *
 * `sid` 由调用方生成并负责其生命周期（建议 `${threadId}:${terminalId}`）；
 * 执行侧没有这个 `sid` 就派生 shell，有就复用——所以重连不需要单独的「打开」方法。
 */
export interface PtyAttachParams {
  /** 会话标识，执行侧按它登记 pty 进程 */
  sid: string;
  /** shell 初始工作目录；缺省为执行侧 homedir */
  cwd?: string;
  cols?: number;
  rows?: number;
}

/** `pty.attach` 出参。 */
export interface PtyAttachResult {
  sid: string;
  /** 当前屏幕的完整序列化内容，调用方直接回放给终端 UI */
  snapshot: string;
  /** 本次接管的输出流代号，每次 attach 自增；旧的输出流随即作废 */
  gen: number;
  cols: number;
  rows: number;
  /** true 表示本次新建了 shell，false 表示复用了保活中的会话 */
  created: boolean;
}

/** `pty.resize` 入参。 */
export interface PtyResizeParams {
  sid: string;
  cols: number;
  rows: number;
}

/** `pty.detach` / `pty.close` 入参。 */
export interface PtySessionParams {
  sid: string;
}

/** 输出流的名字：`pty.out:<sid>:<gen>`，由执行侧开、调用方收。 */
export function ptyOutputStreamId(sid: string, gen: number): string {
  return `pty.out:${sid}:${gen}`;
}

/** 输入流的名字：`pty.in:<sid>`，由调用方开、执行侧收。 */
export function ptyInputStreamId(sid: string): string {
  return `pty.in:${sid}`;
}

/** 从输出流名里解析出 `{ sid, gen }`，不是终端流时返回 `undefined`。 */
export function parsePtyOutputStreamId(id: string): { sid: string; gen: number } | undefined {
  if (!id.startsWith('pty.out:')) return undefined;
  const rest = id.slice('pty.out:'.length);
  const split = rest.lastIndexOf(':');
  if (split <= 0) return undefined;
  const gen = Number(rest.slice(split + 1));
  if (!Number.isInteger(gen)) return undefined;
  return { sid: rest.slice(0, split), gen };
}

/**
 * 退出流的名字：`pty.exit:<sid>:<gen>`。
 *
 * 会话结束时执行侧开一条一次性流，只写一个 JSON 块 `{ code, message? }` 就结束——
 * 退出码与原因走独立流，不污染终端字节流（类比 HTTP trailer）。
 */
export function ptyExitStreamId(sid: string, gen: number): string {
  return `pty.exit:${sid}:${gen}`;
}

/** 从退出流名里解析出 `{ sid, gen }`，不是终端流时返回 `undefined`。 */
export function parsePtyExitStreamId(id: string): { sid: string; gen: number } | undefined {
  if (!id.startsWith('pty.exit:')) return undefined;
  const rest = id.slice('pty.exit:'.length);
  const split = rest.lastIndexOf(':');
  if (split <= 0) return undefined;
  const gen = Number(rest.slice(split + 1));
  if (!Number.isInteger(gen)) return undefined;
  return { sid: rest.slice(0, split), gen };
}

/** 从输入流名里解析出 `sid`，不是终端流时返回 `undefined`。 */
export function parsePtyInputStreamId(id: string): string | undefined {
  if (!id.startsWith('pty.in:')) return undefined;
  const sid = id.slice('pty.in:'.length);
  return sid || undefined;
}
