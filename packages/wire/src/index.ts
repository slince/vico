// @vico/wire - barrel

export { WireChannel, WireRpcError } from './channel.js';
export type { WireChannelOptions, WireHandler } from './channel.js';
export { decodeFrame, encodeFrame, fromBase64, toBase64 } from './codec.js';
export { createMemoryPair } from './memory.js';
export type { MemoryPair } from './memory.js';
export { ENV_CAPABILITY, MIN_PROTOCOL_VERSION, PROTOCOL_VERSION, WIRE_METHODS } from './protocol.js';
export { negotiateVersion } from './version-negotiation.js';
export type { VersionVerdict } from './version-negotiation.js';
export type {
  BashCancelParams,
  BashExecParams,
  BashExecResult,
  EnvInfo,
  Frame,
  FsDirEntry,
  FsReadFileResult,
  FsReadTextResult,
  FsStat,
  FsWriteFileParams,
  WireError,
  WireErrorCode,
  WireMethod,
  WireRole,
} from './protocol.js';
export type { WireCloseInfo, WireTransport } from './transport.js';
export { webSocketTransport } from './ws-transport.js';
