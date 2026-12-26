// @vico/wire - 版本协商测试

import { describe, expect, it } from 'vitest';

import { MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from './protocol.js';
import { negotiateVersion } from './version-negotiation.js';

describe('negotiateVersion', () => {
  it('同版本区间取交集', () => {
    expect(negotiateVersion(PROTOCOL_VERSION, MIN_PROTOCOL_VERSION)).toEqual({
      ok: true,
      version: PROTOCOL_VERSION,
    });
  });

  it('对端只会 v1 时降级到 v1，仍可连接', () => {
    expect(negotiateVersion(1)).toEqual({ ok: true, version: 1 });
    expect(negotiateVersion(1, 1)).toEqual({ ok: true, version: 1 });
  });

  it('对端最高版本更高时，用本端最高版本', () => {
    expect(negotiateVersion(PROTOCOL_VERSION + 5, 1)).toEqual({
      ok: true,
      version: PROTOCOL_VERSION,
    });
  });

  it('区间无交集时给出双方版本范围', () => {
    const verdict = negotiateVersion(9, 5);
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.message).toContain('v5..v9');
  });

  it('非法版本号直接判不兼容', () => {
    expect(negotiateVersion(undefined).ok).toBe(false);
    expect(negotiateVersion(1.5).ok).toBe(false);
    expect(negotiateVersion(0).ok).toBe(false);
  });

  it('非法 minVersion 按「只会 version」处理，不放大区间', () => {
    // minVersion 乱填时不能因此被当成兼容更大范围
    expect(negotiateVersion(9, Number.NaN)).toEqual(negotiateVersion(9, undefined));
  });
});
