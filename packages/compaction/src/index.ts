// @vico/compaction - 上下文压缩

export {ModelContextCompactor} from './model-context-compactor.js';
export {ManualCompactionError, TargetPressureConfigError} from './errors.js';
export {isContextOverflowError} from './overflow-detection.js';
export type {
  CompactionContext,
  ContextCompactor,
  CompactionTrigger,
  CompactionResult,
  CompactionRunOptions,
  ManualCompactionErrorCode,
  ModelContextCompactorOptions,
} from './types.js';
export type {CompactionSettings} from './compaction-config.js';
