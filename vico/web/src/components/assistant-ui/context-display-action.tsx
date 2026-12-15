"use client";

// 1. UI / 子组件
import {
  ComposerContext,
  type ComposerUsage,
} from "@/components/assistant-ui/elements/composer";
import { useThreadTokenUsage } from "@/components/assistant-ui/utils/use-thread-token-usage";

// 2. Hooks / Stores
import { useAgentSelection } from "@/stores/agent-selection";

// 后端暂未上报 system/tool 独立口径，先硬编码占位（k 单位，1 = 1k）
const SYSTEM_PROMPT_TOKENS = 1;
const TOOL_SCHEMA_TOKENS = 3;
/** 取不到当前 Agent 模型的上下文窗口时的回退总量（k） */
const FALLBACK_CONTEXT_WINDOW_K = 200;

/** ComposerContext 按千位展示（12 渲染为 12k），此处把原始 token 数折算为 k 单位 */
function toK(tokens: number): number {
  return tokens / 1000;
}

/**
 * Composer 动作区中的上下文用量指示器。
 *
 * 复用 composer.tsx 里的 ComposerContext（环形按钮 + hover 展开用量面板）。
 * system/tools 暂为硬编码占位，messages 取当前线程实际已用 token
 * （useThreadTokenUsage，与顶部工具栏同源）；总量优先取当前 Agent 模型的
 * 真实上下文窗口，取不到时回退固定值，避免与顶栏显示不一致。
 */
export function ContextDisplayAction() {
  const usage = useThreadTokenUsage();
  const contextWindow = useAgentSelection((s) => s.selectedAgent?.llm?.context_window);

  const composerUsage: ComposerUsage = {
    system: SYSTEM_PROMPT_TOKENS,
    tools: TOOL_SCHEMA_TOKENS,
    messages: toK(usage?.totalTokens ?? 0),
    total: contextWindow && contextWindow > 0
      ? toK(contextWindow)
      : FALLBACK_CONTEXT_WINDOW_K,
  };

  return <ComposerContext usage={composerUsage} />;
}