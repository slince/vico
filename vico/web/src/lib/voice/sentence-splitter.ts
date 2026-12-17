/**
 * 流式文本按句切分 —— 让 TTS 能"边生成边念"。
 *
 * 模型返回的是逐 token 的增量文本，如果等整段生成完再合成，用户会先干等几秒。
 * 这里把增量攒成句子，每凑够一句就送去合成，首句开口时间约等于"第一句生成时间 + 一次合成"。
 *
 * 切分规则偏保守：宁可句子长一点，也不要在数字、缩写中间断开。
 */

/** 句末标点（中英文） */
const SENTENCE_END = /[。！？!?；;\n]/;

/** 逗号等次级停顿：句子过长时才在此处切，避免一句话念到一半等半天 */
const CLAUSE_END = /[，,、：:]/;

/** 单句软上限（字符）：超过后在最近的逗号处切，仍然没有就硬切 */
const SOFT_MAX_CHARS = 80;

/** 单次送合成的最小长度：太短的片段合成出来语流很碎 */
const MIN_CHARS = 6;

export interface SentenceSplitter {
  /**
   * 推入一段增量文本。
   *
   * @param delta - 模型新产出的文字
   * @returns 本次可以立刻送合成的完整句子（可能为空数组）
   */
  push(delta: string): string[];

  /** 结束生成：把残留的半句吐出来（可能为 null） */
  flush(): string | null;

  /** 当前尚未吐出的缓冲内容（用于界面展示"正在念什么"） */
  pending(): string;
}

/**
 * 创建一个句子切分器。
 *
 * 每个语音会话一个实例：切换会话/重新开始时要丢弃旧缓冲，不要跨轮复用。
 */
export function createSentenceSplitter(): SentenceSplitter {
  let buffer = '';

  const take = (end: number): string => {
    const sentence = buffer.slice(0, end).trim();
    buffer = buffer.slice(end);
    return sentence;
  };

  return {
    push(delta: string): string[] {
      buffer += delta;
      const out: string[] = [];

      // 循环处理：一次增量里可能包含多句
      for (;;) {
        const match = buffer.match(SENTENCE_END);
        if (match?.index != null) {
          // 句末标点后可能紧跟引号/括号，一并带走，避免残留 "」" 单独成句
          let end = match.index + 1;
          while (end < buffer.length && /[」』”’"')）]/.test(buffer[end] ?? '')) end += 1;
          const sentence = take(end);
          if (sentence.length >= 1) out.push(sentence);
          continue;
        }

        // 没有句末标点但已经很长：找最近的分句标点切，找不到就硬切
        if (buffer.length > SOFT_MAX_CHARS) {
          const clauseIdx = [...buffer].reduce((acc, ch, i) => (CLAUSE_END.test(ch) ? i : acc), -1);
          const cut = clauseIdx > MIN_CHARS ? clauseIdx + 1 : SOFT_MAX_CHARS;
          out.push(take(cut));
          continue;
        }
        break;
      }

      return out;
    },

    flush(): string | null {
      const rest = buffer.trim();
      buffer = '';
      return rest.length > 0 ? rest : null;
    },

    pending(): string {
      return buffer;
    },
  };
}
