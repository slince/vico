// @vico/wire - 协议层：帧定义、方法名、错误码与协议版本

/**
 * 当前协议版本。
 *
 * 每次新增/改动帧结构都要 +1。双端在 `hello` 里各报一个区间
 * `[minVersion, version]`，握手时取交集：有交集才继续，否则下发
 * `PROTOCOL_VERSION` 错误并关闭连接——不允许「连上了但每条请求都失败」
 * 这种半死状态，那样只会让排障变成猜谜。
 */
export const PROTOCOL_VERSION = 2;

/**
 * 本实现仍能正常工作的最低协议版本。
 *
 * 写新帧时不改它（新帧只在新版本里用），只有真的不再兼容旧版报文时
 * 才抬高——抬高意味着旧版对方直接连不上，属于破坏性变更。
 *
 * 版本历史：
 * - 1：`req` / `res` 一问一答（`bash.exec`、`fs.*`），非流式。
 * - 2：握手带区间协商（本版新增），帧集合与 v1 相同，因此 `minVersion` 仍为 1。
 */
export const MIN_PROTOCOL_VERSION = 1;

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

/**
 * 帧定义。握手之后两端完全对称，都可能发 `req`。
 *
 * `hello` 的版本字段：`version` 是发送方最高支持的协议版本，`minVersion` 是它
 * 仍能正常工作的最低版本（缺省视为与 `version` 相同，兼容不认识该字段的旧实现）。
 */
export type Frame =
  | {
      t: 'hello';
      role: WireRole;
      version: number;
      /** 发送方最低可接受版本；缺省时按 `version` 处理 */
      minVersion?: number;
      token?: string;
      env?: EnvInfo;
    }
  | { t: 'hello-ok'; envId: string; version: number }
  | { t: 'hello-error'; error: WireError }
  | { t: 'req'; id: string; method: string; params: unknown }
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
