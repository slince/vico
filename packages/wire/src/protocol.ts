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
 * - 3：新增流式帧 `stream` / `stream-ack` / `stream-close`（长命令边跑边回）。
 */
export const PROTOCOL_VERSION = 3;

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
  /** 远端 pty 会话（交互式终端）。帧族尚未实现，当前 daemon 只上报 bash/fs */
  screen: 'screen',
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

/** 流式分块所属的输出流。 */
export type StreamKind = 'stdout' | 'stderr';

/** 调用方收到的流式分块。 */
export interface StreamChunk {
  /** 该调用内自增序号，从 0 开始；用于排障对账（传输本身有序） */
  seq: number;
  /** 分块属于哪条输出流 */
  stream: StreamKind;
  /** 分块内容；`encoding` 为 `base64` 时是二进制 */
  text: string;
  /** 分块编码，缺省 `utf8` */
  encoding: 'utf8' | 'base64';
}

/**
 * 帧定义。握手之后两端完全对称，都可能发 `req`。
 *
 * 流式调用：`req` 带 `stream: true` 时，被调方可以在最终 `res` 之前连续推
 * `stream` 帧；调用方按 `stream-ack` 回累计消费字节做流控，并可用
 * `stream-close` 要求被调方提前收尾。没有 `stream: true` 的请求一旦收到
 * `stream` 帧即视为协议错误（见 `WireChannel`）。
 */
export type Frame =
  | { t: 'hello'; role: WireRole; version: number; token?: string; env?: EnvInfo }
  | { t: 'hello-ok'; envId: string; version: number }
  | { t: 'hello-error'; error: WireError }
  | { t: 'req'; id: string; method: string; params: unknown; stream?: boolean }
  | {
      t: 'stream';
      id: string;
      seq: number;
      stream: StreamKind;
      chunk: string;
      /** 缺省 `utf8` */
      encoding?: 'utf8' | 'base64';
    }
  | { t: 'stream-ack'; id: string; bytes: number }
  | { t: 'stream-close'; id: string; reason: 'consumer_error' | 'cancelled' }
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
