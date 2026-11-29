/**
 * 工具执行摘要与扩展工具定义的类型定义。
 *
 * ToolRunActivitySummary / ToolSummarizer 描述「工具在一行摘要里展示什么」。
 * VicoToolkitDefinitionEntry 在 assistant-ui 的 ToolkitDefinitionEntry 之上扩展
 * summarize 字段，让每个工具在声明处即可自述摘要。所有工具经 tools/toolkit.ts
 * 的 defineToolkit 聚合，运行期提示行（AssistantThinking）按 part.toolName
 * 直接取用 render / summarize。
 *
 * i18n 约定：工具定义在模块加载期求值，拿不到 `t`，因此 summarize 只返回
 * 「i18n key + 插值参数」（ToolRunActivityText），由消费端按当前语言渲染。
 */
import type { ToolkitDefinitionEntry } from "@assistant-ui/react";
import type { LucideIcon } from "lucide-react";

/**
 * 一行活动描述的本地化描述符：i18n key + 插值参数。
 *
 * key 位于 assistant 命名空间的 `tool.summarize.*` 下；values 对应 key 里的
 * `{{path}}` / `{{n}}` 等占位符。工具入参仍在流式解析时某个值可能为 undefined，
 * 由消费端跳过并兜底成工具名，避免渲染出「读取 」这类残句。
 */
export type ToolRunActivityText = {
  /** i18n key，如 `tool.summarize.read` */
  key: string;

  /** 插值参数；值允许暂时缺失（半截 JSON 解析阶段） */
  values?: Record<string, string | number | undefined>;
};

/** 单个工具的一行摘要 */
export type ToolRunActivitySummary = {
  /** 行首图标，缺省回退 WrenchIcon */
  icon?: LucideIcon;

  /** 标题，缺省用工具名 */
  title?: string;

  /** 描述：关键参数摘要（如 bash 的 command、文件工具的 path），由消费端翻译后展示 */
  description?: ToolRunActivityText;
};

/** 由工具 args 折叠出摘要的函数 */
export type ToolSummarizer<TArgs = Record<string, unknown>> = (
  args: TArgs,
) => ToolRunActivitySummary;

/**
 * Vico 自定义的工具定义项 —— 在 assistant-ui 的 ToolkitDefinitionEntry 基础上
 * 扩展 summarize，使工具在声明处即可自述摘要。
 */
export type VicoToolkitDefinitionEntry<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
> = ToolkitDefinitionEntry<TArgs, TResult> & {
  /** 把工具调用折叠成一行摘要；缺省回退工具名 */
  summarize?: ToolSummarizer<TArgs>;
};
