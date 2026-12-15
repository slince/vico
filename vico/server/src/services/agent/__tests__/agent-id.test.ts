import { describe, expect, it } from 'vitest';

import { allocateAgentId, isUniqueViolation, slugifyAgentName } from '../agent-id.js';

/** 构造一个「已占用 id 集合」的 exists 回调 */
function occupied(...ids: string[]) {
  const set = new Set(ids);
  return async (id: string) => set.has(id);
}

describe('slugifyAgentName', () => {
  it('中文转拼音并用 - 连接', () => {
    expect(slugifyAgentName('客服助手')).toBe('ke-fu-zhu-shou');
    expect(slugifyAgentName('数据分析师')).toBe('shu-ju-fen-xi-shi');
  });

  it('中英混排保持顺序', () => {
    expect(slugifyAgentName('数据分析师 Agent')).toBe('shu-ju-fen-xi-shi-agent');
    expect(slugifyAgentName('AI 写作助手')).toBe('ai-xie-zuo-zhu-shou');
  });

  it('英文保留、变音符号归一', () => {
    expect(slugifyAgentName('Customer Support')).toBe('customer-support');
    expect(slugifyAgentName('Café Bot')).toBe('cafe-bot');
  });

  it('标点、emoji、空白折叠为单个 -', () => {
    expect(slugifyAgentName('  Code  Reviewer!!  ')).toBe('code-reviewer');
    expect(slugifyAgentName('你好🎉')).toBe('ni-hao');
    expect(slugifyAgentName('a___b')).toBe('a-b');
  });

  it('不可拉丁化的文字被丢弃，整名不可用时兜底 agent', () => {
    expect(slugifyAgentName('🎉🎉')).toBe('agent');
    expect(slugifyAgentName('   ')).toBe('agent');
    expect(slugifyAgentName('')).toBe('agent');
    // 假名 / 韩文 / 西里尔文不在拼音范围，会被丢弃（汉字即使来自日文仍按拼音处理）
    expect(slugifyAgentName('ひしょ')).toBe('agent');
    expect(slugifyAgentName('비서')).toBe('agent');
    expect(slugifyAgentName('Помощник')).toBe('agent');
  });

  it('最多保留 6 个词段', () => {
    expect(slugifyAgentName('一 二 三 四 五 六 七 八')).toBe('yi-er-san-si-wu-liu');
  });

  it('超长截断到 40 字符且不以 - 结尾', () => {
    const slug = slugifyAgentName('a'.repeat(20) + ' ' + 'b'.repeat(20) + ' ' + 'c'.repeat(20));
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('保留名追加 -agent 后缀', () => {
    expect(slugifyAgentName('.')).toBe('agent');
    expect(slugifyAgentName('con')).toBe('con-agent');
    expect(slugifyAgentName('nul')).toBe('nul-agent');
  });

  it('结果始终满足 URL / 目录名安全字符集', () => {
    for (const name of ['客服助手', 'Café Bot!!', '  .  ', '你好世界 hello world', '🎉']) {
      expect(slugifyAgentName(name)).toMatch(/^[a-z0-9-]+$/);
    }
  });
});

describe('allocateAgentId', () => {
  it('无冲突时直接使用 slug', async () => {
    await expect(allocateAgentId('客服助手', occupied())).resolves.toBe('ke-fu-zhu-shou');
  });

  it('冲突时按 -2、-3 递增', async () => {
    await expect(
      allocateAgentId('客服助手', occupied('ke-fu-zhu-shou', 'ke-fu-zhu-shou-2')),
    ).resolves.toBe('ke-fu-zhu-shou-3');
  });

  it('顺序后缀用尽后使用随机后缀', async () => {
    const taken = new Set<string>(['demo']);
    for (let i = 2; i <= 50; i++) taken.add(`demo-${i}`);
    const id = await allocateAgentId('demo', async (candidate) => taken.has(candidate));
    expect(id).toMatch(/^demo-[a-z0-9]{4}$/);
    expect(taken.has(id)).toBe(false);
  });

  it('兜底 slug 同样参与冲突处理', async () => {
    await expect(allocateAgentId('🎉', occupied('agent'))).resolves.toBe('agent-2');
  });
});

describe('isUniqueViolation', () => {
  it('识别 sqlite / libsql 唯一约束错误', () => {
    expect(isUniqueViolation(new Error('UNIQUE constraint failed: agents.id'))).toBe(true);
    expect(isUniqueViolation(new Error('SQLITE_CONSTRAINT: ...'))).toBe(true);
    expect(isUniqueViolation(new Error('disk I/O error'))).toBe(false);
  });
});