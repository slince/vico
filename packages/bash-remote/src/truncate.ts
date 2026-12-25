// @vico/bash-remote - 输出截断：保留头部与尾部，中间省略

/** 截断结果。 */
export interface TruncateResult {
  /** 截断后的文本；未超限时为原文 */
  text: string;
  /** 是否发生了截断 */
  truncated: boolean;
  /** 被省略的字节数（未截断时为 0） */
  omittedBytes: number;
}

/** 省略标记里展示的字节数上限，避免标记本身太长。 */
const ELLIPSIS_TEMPLATE = (bytes: number) => `\n…（已省略 ${bytes} 字节）…\n`;

/**
 * 按字节上限截断输出，保留头部与尾部各 1/4。
 *
 * 尾部必须保留：编译错误、测试结论几乎都集中在输出的最后几行，只留头部等于
 * 把最有用的信息丢掉。中间部分由调用方引导模型去读执行侧的溢出文件。
 *
 * 字符边界处理：按 UTF-8 字节切分后再解码，边界上的半个字符会产生 `U+FFFD`，
 * 直接剔除，避免把乱码塞进模型上下文。
 *
 * @param text - 原始输出
 * @param maxBytes - 允许的字节上限
 * @returns 截断结果
 */
export function truncateOutput(text: string, maxBytes: number): TruncateResult {
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (totalBytes <= maxBytes || maxBytes <= 0) {
    return { text, truncated: false, omittedBytes: 0 };
  }

  const buffer = Buffer.from(text, 'utf8');
  const halfBudget = Math.floor(maxBytes / 4);
  const headBytes = Math.min(halfBudget, buffer.length);
  const tailBytes = Math.min(halfBudget, buffer.length - headBytes);

  const head = stripReplacement(buffer.subarray(0, headBytes).toString('utf8'), 'end');
  const tail = stripReplacement(buffer.subarray(buffer.length - tailBytes).toString('utf8'), 'start');

  const omittedBytes = buffer.length - headBytes - tailBytes;

  return {
    text: `${head}${ELLIPSIS_TEMPLATE(omittedBytes)}${tail}`,
    truncated: true,
    omittedBytes,
  };
}

/**
 * 去掉解码产生的替换字符。
 *
 * @param text - 解码后的文本
 * @param side - `end` 去掉尾部残留，`start` 去掉头部残留
 * @returns 清理后的文本
 */
function stripReplacement(text: string, side: 'start' | 'end'): string {
  return side === 'end' ? text.replace(/\uFFFD+$/, '') : text.replace(/^\uFFFD+/, '');
}
