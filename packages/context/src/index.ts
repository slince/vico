// @vico/context - 上下文洋葱模型处理器

export {
  ModelRequestContext,
  type AgentRef,
} from './model-request-context.js';
export {
  PromptSectionBuilder,
  type PromptSection,
} from './prompt-section-builder.js';
// ToolRegistry 已迁至 @vico/tool（Agent 契约直接依赖工具包），此处保留再导出以兼容旧引用
export { ToolRegistry } from '@vico/tool';
export {
  Priority,
  type ContextProcessor,
} from './context-processor.js';
export { SystemPromptProcessor } from './system-prompt-processor.js';
export { SkillProcessor } from './skill-processor.js';
export { MemoryProcessor } from './memory-processor.js';
