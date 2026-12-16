// @vico/compaction — 上下文超限错误识别（多 provider 文案 + 结构化错误码）

/** cause 链最大展开深度，防循环引用与超深嵌套 */
const MAX_CAUSE_DEPTH = 5;

/**
 * 结构化错误码：provider 明确表达「输入超出上下文窗口」的 `code` / `type`。
 *
 * 与文案规则互补——有 code 时不必依赖措辞。
 */
const OVERFLOW_CODES: ReadonlySet<string> = new Set([
  // OpenAI
  'context_length_exceeded',
  // Anthropic（部分网关会把它透出成 code）
  'prompt_too_long',
  'input_too_long',
  // Google Gemini
  'token_count_exceeds_maximum',
]);

/**
 * 文案规则：覆盖主流 provider 的超限报错措辞。
 *
 * 逐条独立匹配（不依赖顺序），命中任意一条即判定超限。
 */
const OVERFLOW_TEXT_PATTERNS: readonly RegExp[] = [
  // 通用：context length / context window 超限
  /context[\s_-]?length/i,
  /maximum context/i,
  /context window/i,
  /exceeds? (?:the )?(?:model'?s )?maximum context/i,
  /上下文.{0,8}(?:超限|超出)|超出.{0,8}(?:上下文|窗口)|输入.{0,4}过长/,
  // Anthropic：「prompt is too long: 208310 tokens > 200000 maximum」
  /prompt is too long/i,
  /input (?:is )?too long/i,
  /input length and .{0,20}max_tokens.{0,20}exceed/i,
  /reduce the length of the (?:messages|prompt|input)/i,
  // Google Gemini：「input token count (X) exceeds the maximum number of tokens allowed (Y)」
  /token count .{0,40}exceed(?:s|ed)?/i,
  /exceed(?:s|ed)? the maximum number of tokens/i,
  // 通用表述
  /too many tokens/i,
  /token limit/i,
];

/** 从任意形状的错误中提取可用于匹配的文本线索（message / code / type / 嵌套 error / cause 链） */
function collectErrorTexts(error: unknown, depth = 0, out: string[] = [], seen = new Set<object>()): string[] {
  if (depth > MAX_CAUSE_DEPTH) return out;

  if (typeof error === 'string') {
    out.push(error);
    return out;
  }
  if (typeof error !== 'object' || error === null) return out;
  if (seen.has(error)) return out; // 防御自引用
  seen.add(error);

  const e = error as {
    message?: unknown;
    code?: unknown;
    type?: unknown;
    error?: unknown;
    cause?: unknown;
  };

  if (typeof e.message === 'string') out.push(e.message);
  if (typeof e.code === 'string') out.push(e.code);
  if (typeof e.type === 'string') out.push(e.type);

  // SDK 常把原始错误包一层：OpenAI 的 APIError.error = { message, type, code, param }
  if (e.error !== undefined && typeof e.error === 'object' && e.error !== null) {
    collectErrorTexts(e.error, depth + 1, out, seen);
  }

  if (e.cause !== undefined) {
    collectErrorTexts(e.cause, depth + 1, out, seen);
  }

  return out;
}

/**
 * 判断错误是否为「上下文超限」。
 *
 * 综合两类线索：
 * 1. 结构化错误码（`code` / `type`，含嵌套在 `error.error` 里的）
 * 2. 文案规则（`message`，含 `cause` 链里的原始错误）
 *
 * 超限是唯一可由「压缩历史后重试」恢复的错误类型，因此这里宁可识别得宽一些：
 * 只要线索里出现明确的上下文/长度超限表述即判定成立，其余（鉴权、限流、参数错误）
 * 一律返回 false。
 *
 * @param error - 任意形状的错误（Error / 字符串 / provider SDK 错误对象）
 */
export function isContextOverflowError(error: unknown): boolean {
  const texts = collectErrorTexts(error);
  for (const text of texts) {
    if (OVERFLOW_CODES.has(text)) return true;
  }
  for (const text of texts) {
    if (OVERFLOW_TEXT_PATTERNS.some((pattern) => pattern.test(text))) return true;
  }
  return false;
}
