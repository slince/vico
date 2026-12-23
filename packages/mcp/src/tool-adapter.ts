// @vico/mcp - MCP 工具 → @vico/tool Tool 适配

import type {CallToolResult, Tool as McpTool} from '@modelcontextprotocol/client';
import {z} from 'zod';

import type {Tool} from '@vico/tool';

/**
 * 工具名前缀分隔符。
 *
 * 前缀是强制的：不同 server 一定有同名工具（`read_file` 之类），
 * 且模型需要从名字上看出这个能力来自外部服务，审批时才有判断依据。
 */
const NAME_PREFIX = 'mcp';
const NAME_SEP = '__';

/** 工具描述上限：MCP 描述是外部输入，过长会挤占 system prompt */
const MAX_DESCRIPTION_LENGTH = 1024;

/** 允许出现在工具名里的字符 */
const INVALID_NAME_CHARS = /[^a-zA-Z0-9_-]/g;

/** 把 server / tool 名清洗成可安全拼进工具名的片段 */
export function sanitizeToolSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(INVALID_NAME_CHARS, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'unnamed';
}

/** 生成对外暴露的工具名：`mcp__{server}__{tool}` */
export function mcpToolName(server: string, tool: string): string {
  return [NAME_PREFIX, sanitizeToolSegment(server), sanitizeToolSegment(tool)].join(NAME_SEP);
}

/**
 * 描述归一化：压平空白、截断、标注来源。
 *
 * 来源前缀不是装饰——它让模型知道这段描述来自第三方 server，
 * 而不是 Vico 自己的工具定义，从而在遇到可疑指令性文案时保持警惕。
 */
function normalizeDescription(server: string, tool: string, raw?: string): string {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim();
  const body = text || `MCP 工具 ${tool}`;
  const prefix = `[mcp:${server}] `;
  const room = MAX_DESCRIPTION_LENGTH - prefix.length;
  return prefix + (body.length > room ? `${body.slice(0, room - 1)}…` : body);
}

/**
 * JSON Schema → zod。
 *
 * MCP 的入参是 JSON Schema 2020-12，zod 4 内置 `fromJSONSchema` 直接转，
 * 无需引入 ajv。转换失败（循环 $ref、超纲关键字）时退化为宽松对象：
 * 参数校验交给 server 自己，但审批策略仍按 `always` 兜底，不会因此放宽。
 */
function toInputSchema(inputSchema: unknown): z.ZodTypeAny {
  try {
    return z.fromJSONSchema(inputSchema as never) as unknown as z.ZodTypeAny;
  } catch {
    return z.looseObject({}) as unknown as z.ZodTypeAny;
  }
}

/**
 * 把 `CallToolResult` 归一化成模型可读的输出。
 *
 * 优先用 `structuredContent`（结构化的直接给对象，模型好推理）；
 * 否则拼接文本块，非文本块降级成占位说明——图片/音频当前没有落盘通道，
 * 直接塞给模型只会浪费 token。
 */
export function normalizeCallResult(result: CallToolResult): unknown {
  if (result.isError) {
    const detail = renderContentBlocks(result.content);
    throw new Error(detail || 'MCP 工具执行失败');
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  return renderContentBlocks(result.content);
}

/**
 * 渲染内容块。
 *
 * 这里按宽松结构判型而非 exhaustive switch：`ContentBlock` 联合在协议版本间
 * 会增删成员，硬编码会让升级 SDK 时直接编译失败。
 */
function renderContentBlocks(blocks: CallToolResult['content'] | undefined): string {
  if (!blocks?.length) return '';
  const parts: string[] = [];
  for (const block of blocks) {
    const b = block as {
      type?: string;
      text?: string;
      mimeType?: string;
      uri?: string;
      resource?: {uri?: string; text?: string; mimeType?: string};
    };
    if (b.type === 'text' && b.text) {
      parts.push(b.text);
    } else if (b.type === 'image' || b.type === 'audio') {
      parts.push(`[${b.type} ${b.mimeType ?? 'unknown'}]`);
    } else if (b.resource) {
      parts.push(b.resource.text ?? `[resource ${b.resource.uri ?? 'unknown'}]`);
    } else if (b.uri) {
      parts.push(`[resource ${b.uri}]`);
    }
  }
  return parts.join('\n');
}

/** 调用转发函数：由 {@link McpClientManager} 实现 */
export interface McpCallFn {
  (server: string, tool: string, args: unknown): Promise<unknown>;
}

/**
 * 单个 MCP 工具 → Vico Tool。
 *
 * 审批策略 deliberately 保守：只有 server 明确声明 `readOnlyHint` 才当作只读，
 * 其余一律 `always` 走人工审批。`destructiveHint` 只是“声明”，不构成保证。
 */
export function adaptMcpTool(
  server: string,
  tool: McpTool,
  call: McpCallFn,
): Tool {
  const readOnly = tool.annotations?.readOnlyHint === true;
  return {
    name: mcpToolName(server, tool.name),
    description: normalizeDescription(server, tool.name, tool.description),
    inputSchema: toInputSchema(tool.inputSchema),
    policy: readOnly ? 'auto' : 'always',
    kind: readOnly ? 'readonly' : 'mutation',
    tags: [],
    execute: async (toolCall) => call(server, tool.name, toolCall.args),
  } as Tool;
}

/** 批量适配一个 server 的全部工具 */
export function adaptMcpTools(
  server: string,
  tools: McpTool[],
  call: McpCallFn,
): Tool[] {
  return tools.map((tool) => adaptMcpTool(server, tool, call));
}
