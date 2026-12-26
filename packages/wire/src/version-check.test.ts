// @vico/wire - 协议版本校验测试

import { describe, expect, it } from 'vitest';

import { PROTOCOL_VERSION } from './protocol.js';
import { checkVersion } from './version-check.js';

describe('checkVersion', () => {
  it('版本一致时通过', () => {
    expect(checkVersion(PROTOCOL_VERSION)).toEqual({ ok: true });
  });

  it('旧版本不接受（不为旧端让路）', () => {
    const verdict = checkVersion(1);
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.message).toContain('v1');
  });

  it('更高版本也不接受', () => {
    expect(checkVersion(PROTOCOL_VERSION + 1).ok).toBe(false);
  });

  it('非法版本号一律拒绝', () => {
    expect(checkVersion(undefined).ok).toBe(false);
    expect(checkVersion('2').ok).toBe(false);
    expect(checkVersion(2.5).ok).toBe(false);
  });
});
