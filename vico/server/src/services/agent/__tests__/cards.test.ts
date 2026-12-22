import { describe, expect, it } from 'vitest';

import {
  MAX_AGENT_CARDS,
  isCardConfigTooLarge,
  parseAgentCards,
  serializeAgentCards,
} from '../cards.js';

describe('parseAgentCards', () => {
  it('正常数组原样解析', () => {
    const cards = parseAgentCards(
      JSON.stringify([
        { id: 'c1', type: 'weather', config: { location: '南京' } },
        { id: 'c2', type: 'stocks', config: { symbols: ['sh600519'] } },
      ]),
    );
    expect(cards).toHaveLength(2);
    expect(cards[0]).toEqual({ id: 'c1', type: 'weather', config: { location: '南京' } });
  });

  it('空值 / 非法 JSON / 非数组一律降级为空数组', () => {
    expect(parseAgentCards(null)).toEqual([]);
    expect(parseAgentCards('')).toEqual([]);
    expect(parseAgentCards('not-json')).toEqual([]);
    expect(parseAgentCards('{"id":"c1"}')).toEqual([]);
  });

  it('保留任意 type（卡片插件化后类型不限），只丢弃结构不完整的项', () => {
    const cards = parseAgentCards(
      JSON.stringify([
        { id: 'ok', type: 'weather', config: {} },
        { id: 'plugin', type: 'calendar', config: {} },
        { id: '', type: 'weather', config: {} },
        { type: 'weather', config: {} },
        'garbage',
      ]),
    );
    expect(cards.map((c) => c.id)).toEqual(['ok', 'plugin']);
  });

  it('宽度覆盖随实例保存，非法宽度丢弃该字段', () => {
    const cards = parseAgentCards(
      JSON.stringify([
        { id: 'full', type: 'weather', config: {}, size: 'full' },
        { id: 'none', type: 'weather', config: {} },
        { id: 'bad', type: 'weather', config: {}, size: 'wide' },
      ]),
    );
    expect(cards[0].size).toBe('full');
    expect(cards[1]).not.toHaveProperty('size');
    // 非法宽度只丢字段，实例本身保留（宽度回落到清单默认值）
    expect(cards[2]).toEqual({ id: 'bad', type: 'weather', config: {} });
  });

  it('高度覆盖随实例保存，越界/非法高度丢弃该字段', () => {
    const cards = parseAgentCards(
      JSON.stringify([
        { id: 'tall', type: 'weather', config: {}, size: 'full', height: 320 },
        { id: 'none', type: 'weather', config: {} },
        { id: 'low', type: 'weather', config: {}, height: 10 },
        { id: 'bad', type: 'weather', config: {}, height: 'auto' },
      ]),
    );
    expect(cards[0]).toEqual({ id: 'tall', type: 'weather', config: {}, size: 'full', height: 320 });
    expect(cards[1]).not.toHaveProperty('height');
    // 越界高度只是回到自适应，实例本身保留
    expect(cards[2]).toEqual({ id: 'low', type: 'weather', config: {} });
    expect(cards[3]).toEqual({ id: 'bad', type: 'weather', config: {} });
  });

  it('缺省 config 补成空对象', () => {
    const cards = parseAgentCards(JSON.stringify([{ id: 'c1', type: 'weather' }]));
    expect(cards[0].config).toEqual({});
  });

  it('超过上限的尾部实例被截断', () => {
    const raw = JSON.stringify(
      Array.from({ length: MAX_AGENT_CARDS + 5 }, (_, i) => ({
        id: `c${i}`,
        type: 'weather',
        config: {},
      })),
    );
    expect(parseAgentCards(raw)).toHaveLength(MAX_AGENT_CARDS);
  });
});

describe('serializeAgentCards', () => {
  it('空列表序列化为 null（清空列）', () => {
    expect(serializeAgentCards([])).toBeNull();
  });

  it('序列化后可被反解析回来', () => {
    const cards = [{ id: 'c1', type: 'weather' as const, config: { location: '北京' } }];
    expect(parseAgentCards(serializeAgentCards(cards))).toEqual(cards);
  });
});

describe('isCardConfigTooLarge', () => {
  it('小配置不超限，超过 4KB 超限', () => {
    expect(isCardConfigTooLarge({ location: '南京' })).toBe(false);
    expect(isCardConfigTooLarge({ blob: 'x'.repeat(5000) })).toBe(true);
  });
});
