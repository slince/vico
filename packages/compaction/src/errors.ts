// @vico/compaction — 压缩错误
import type {ManualCompactionErrorCode} from './types.js';

export class ManualCompactionError extends Error {
  constructor(readonly code: ManualCompactionErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ManualCompactionError';
  }
}

/** pressure 触发但未配置 contextWindow 时抛出（对齐 deepseek TargetPressureConfigError） */
export class TargetPressureConfigError extends Error {
  constructor() {
    super('contextWindow is required for pressure-triggered compaction');
    this.name = 'TargetPressureConfigError';
  }
}

// 超限识别已拆到 overflow-detection.ts；此处保留 re-export，兼容既有导入路径
export {isContextOverflowError} from './overflow-detection.js';
