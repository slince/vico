/**
 * 用户上传的图片必须进入下发给模型的 content。
 *
 * assistant-ui 把上传的附件放在 `message.attachments`（独立字段），
 * 不并进 `message.content`；只读 content 会让图片在客户端被静默丢掉。
 */
import {describe, expect, it} from 'vitest';
import type {ChunkType} from '@vico/stream';

import {createVicoChatModelAdapter} from './chat-model-adapter.js';
import type {VicoRunHandle, VicoRunRequest, VicoTransport} from '../types.js';

/** 桩传输：记录请求体，回一个最简 finish 流 */
function recordingTransport(): {transport: VicoTransport; requests: VicoRunRequest[]} {
  const requests: VicoRunRequest[] = [];
  return {
    requests,
    transport: {
      async run(request: VicoRunRequest): Promise<VicoRunHandle> {
        requests.push(request);
        return {
          threadId: 'thread-1',
          chunks: (async function* () {
            yield {type: 'finish', runId: 'r1', payload: {finishReason: 'stop', totalUsage: {}}} as unknown as ChunkType;
          })(),
        };
      },
      async loadMessages() {
        return {messages: [], hasMore: false};
      },
    },
  };
}

/** 消费 run 生成器（只需跑到请求发出那一刻） */
async function drain(
  adapter: ReturnType<typeof createVicoChatModelAdapter>,
  messages: unknown[],
): Promise<void> {
  const iterator = adapter.run({
    messages,
    abortSignal: new AbortController().signal,
    context: {config: {}},
  } as unknown as Parameters<typeof adapter.run>[0]);
  for await (const _ of iterator) {
    // 忽略快照，本用例只关心请求体
  }
}

const IMAGE_DATA_URL = 'data:image/png;base64,AAAA';

/** 构造一条带上传附件的 user 消息（结构对齐 assistant-ui 的 ThreadUserMessage） */
function userMessageWithAttachment(): unknown {
  return {
    id: 'u1',
    role: 'user',
    createdAt: new Date(),
    content: [{type: 'text', text: '这张图是什么'}],
    attachments: [
      {
        id: 'a1',
        type: 'image',
        name: 'a.png',
        contentType: 'image/png',
        status: {type: 'complete'},
        content: [{type: 'image', image: IMAGE_DATA_URL}],
      },
      {
        // 发送失败的附件不能混进请求
        id: 'a2',
        type: 'image',
        name: 'b.png',
        contentType: 'image/png',
        status: {type: 'incomplete', reason: 'error'},
        content: [{type: 'image', image: 'data:image/png;base64,BBBB'}],
      },
    ],
    metadata: {custom: {}},
  };
}

describe('createVicoChatModelAdapter — 用户上传图片', () => {
  it('把已完成附件的图片 part 拼进 content，并跳过失败附件', async () => {
    const {transport, requests} = recordingTransport();
    const adapter = createVicoChatModelAdapter({
      transport,
      resolveThreadId: async () => 'thread-1',
      agentId: 'agent-1',
    });

    await drain(adapter, [userMessageWithAttachment()]);

    const content = requests[0]?.messages?.[0]?.content as Array<{type: string; text?: string; image?: string}>;
    expect(content.map((part) => part.type)).toEqual(['text', 'image']);
    expect(content[0]?.text).toBe('这张图是什么');
    expect(content[1]?.image).toBe(IMAGE_DATA_URL);
  });
});
