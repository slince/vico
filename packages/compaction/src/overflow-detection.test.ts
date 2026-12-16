import { describe, expect, it } from 'vitest';
import { isContextOverflowError } from './overflow-detection.js';

describe('isContextOverflowError', () => {
  it('匹配 OpenAI 系文案', () => {
    expect(isContextOverflowError(new Error("This model's maximum context length is 128000 tokens. However, your messages resulted in 130512 tokens."))).toBe(true);
    expect(isContextOverflowError(new Error('context_length_exceeded'))).toBe(true);
    expect(isContextOverflowError({ statusCode: 400, message: 'context length' })).toBe(true);
  });

  it('匹配 Anthropic 系文案', () => {
    // 真实报错形态：prompt is too long: 208310 tokens > 200000 maximum
    expect(isContextOverflowError(new Error('prompt is too long: 208310 tokens > 200000 maximum'))).toBe(true);
    expect(isContextOverflowError(new Error('input length and `max_tokens` exceed context limit: 200000 + 65536 > 204800'))).toBe(true);
    expect(isContextOverflowError(new Error('input is too long for requested model'))).toBe(true);
    expect(isContextOverflowError(new Error('messages: text content blocks must be reduced — please reduce the length of the messages'))).toBe(true);
  });

  it('匹配 Gemini 系文案', () => {
    expect(isContextOverflowError(new Error('The input token count (1050000) exceeds the maximum number of tokens allowed (1048576).'))).toBe(true);
  });

  it('匹配中文文案', () => {
    expect(isContextOverflowError(new Error('输入内容超出最大上下文长度'))).toBe(true);
    expect(isContextOverflowError(new Error('输入过长'))).toBe(true);
  });

  it('识别结构化错误码（含 SDK 嵌套 error.error）', () => {
    expect(isContextOverflowError({ code: 'context_length_exceeded', message: 'bad request' })).toBe(true);
    // OpenAI SDK：APIError.error = { message, type, code, param }
    expect(isContextOverflowError({ status: 400, error: { type: 'invalid_request_error', code: 'context_length_exceeded' } })).toBe(true);
  });

  it('沿 cause 链识别被包装的原始错误', () => {
    const wrapped = new Error('request failed', { cause: new Error('prompt is too long: 208310 tokens > 200000 maximum') });
    expect(isContextOverflowError(wrapped)).toBe(true);
    // 两层包装
    const nested = new Error('model call failed', {
      cause: { message: 'upstream 400', error: { code: 'context_length_exceeded' } },
    });
    expect(isContextOverflowError(nested)).toBe(true);
  });

  it('循环引用的 cause 链不会死循环', () => {
    const a: { message: string; cause?: unknown } = { message: 'boom' };
    a.cause = a;
    expect(isContextOverflowError(a)).toBe(false);
  });

  it('非超限错误一律不误判', () => {
    expect(isContextOverflowError(new Error('network error'))).toBe(false);
    expect(isContextOverflowError(new Error('401 Unauthorized: invalid api key'))).toBe(false);
    expect(isContextOverflowError(new Error('429 rate limit exceeded, please retry later'))).toBe(false);
    expect(isContextOverflowError(new Error('invalid request: temperature must be <= 2'))).toBe(false);
    expect(isContextOverflowError({ statusCode: 400, message: 'bad request' })).toBe(false);
    expect(isContextOverflowError(undefined)).toBe(false);
    expect(isContextOverflowError(null)).toBe(false);
  });
});
