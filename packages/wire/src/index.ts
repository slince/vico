// @vico/wire - barrel

export { WireChannel, WireRpcError } from './channel.js';
export type {
  WireCallContext,
  WireCallOptions,
  WireChannelOptions,
  WireHandler,
  WireOpenStreamOptions,
  WireStream,
  WireStreamEvent,
} from './channel.js';
export { decodeFrame, encodeFrame, fromBase64, toBase64 } from './codec.js';
export { createMemoryPair } from './memory.js';
export type { MemoryPair } from './memory.js';
export {
  ENV_CAPABILITY,
  PROTOCOL_VERSION,
  WIRE_METHODS,
  parsePtyExitStreamId,
  parsePtyInputStreamId,
  parsePtyOutputStreamId,
  ptyExitStreamId,
  ptyInputStreamId,
  ptyOutputStreamId,
} from './protocol.js';
export { checkVersion } from './version-check.js';
export type { VersionVerdict } from './version-check.js';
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
  PtyAttachParams,
  PtyAttachResult,
  PtyResizeParams,
  PtySessionParams,
  StreamChunk,
  WireError,
  WireErrorCode,
  WireMethod,
  WireRole,
} from './protocol.js';
export type { WireCloseInfo, WireTransport } from './transport.js';
export { webSocketTransport } from './ws-transport.js';
