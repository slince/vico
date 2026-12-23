/**
 * user 消息里的 image part 必须转成 provider 认的 file part。
 *
 * provider 层只处理 `text` / `file`；原生 image part 直接透传会报「不支持的 part」。
 */
import {describe, expect, it} from 'vitest';
import {convertToLanguageModelPrompt} from './prompt-conversion.js';
import type {ModelMessage} from '@ai-sdk/provider-utils';

const IMAGE_DATA_URL = 'data:image/png;base64,AAAA';

/** 取转换后第一条 user 消息的 content */
async function userContent(messages: ModelMessage[]) {
  // 返回的就是消息数组（类型上标为 Prompt，实际按数组用）
  const converted = (await convertToLanguageModelPrompt({prompt: {messages}})) as unknown as Array<{
    role: string;
    content?: unknown;
  }>;
  const user = converted.find((message) => message.role === 'user');
  return (user?.content ?? []) as Array<Record<string, unknown>>;
}

describe('convertToLanguageModelPrompt — 图片', () => {
  it('data URL 图片转成 base64 file part', async () => {
    const content = await userContent([
      {
        role: 'user',
        content: [
          {type: 'text', text: '这张图是什么'},
          {type: 'image', image: IMAGE_DATA_URL},
        ],
      } as ModelMessage,
    ]);

    expect(content.map((part) => part.type)).toEqual(['text', 'file']);
    expect(content[1]).toMatchObject({
      type: 'file',
      mediaType: 'image/png',
      data: {type: 'data', data: 'AAAA'},
    });
  });

  it('Uint8Array 图片沿用 message 上的 mediaType', async () => {
    const content = await userContent([
      {
        role: 'user',
        content: [{type: 'image', image: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg'}],
      } as ModelMessage,
    ]);

    expect(content[0]).toMatchObject({
      type: 'file',
      mediaType: 'image/jpeg',
      data: {type: 'data', data: new Uint8Array([1, 2, 3])},
    });
  });

  it('http 图片按 URL 传，不塞 base64', async () => {
    const content = await userContent([
      {
        role: 'user',
        content: [{type: 'image', image: 'https://example.com/a.png', mediaType: 'image/png'}],
      } as ModelMessage,
    ]);

    const data = content[0]?.data as {type: string; url?: URL};
    expect(content[0]?.type).toBe('file');
    expect(data.type).toBe('url');
    expect(data.url?.toString()).toBe('https://example.com/a.png');
  });
});
