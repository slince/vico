/**
 * chatModel 适配器：`data-*` 帧不得进入消息内容，必须原样交给宿主的 onData。
 */
import {describe, expect, it} from 'vitest';
import type {ChunkType} from '@vico/stream';

import {createVicoChatModelAdapter} from './chat-model-adapter.js';
import type {VicoDataFrame, VicoRunHandle, VicoRunRequest, VicoTransport} from '../types.js';

/** 桩传输：一次 run 只回给定 chunk 序列 */
function stubTransport(chunks: ChunkType[]): VicoTransport {
  return {
    async run(_request: VicoRunRequest): Promise<VicoRunHandle> {
      return {
        threadId: 'thread-1',
        chunks: (async function* () {
          for (const chunk of chunks) yield chunk;
        })(),
      };
    },
    async loadMessages() {
      return {messages: [], hasMore: false};
    },
  };
}

/** 一次性消费适配器的 run 生成器，收集 yield 的快照 */
async function drain(
  adapter: ReturnType<typeof createVicoChatModelAdapter>,
  messages: unknown[],
) {
  const snapshots = [];
  const iterator = adapter.run({
    messages,
    abortSignal: new AbortController().signal,
    context: {config: {}},
  } as unknown as Parameters<typeof adapter.run>[0]);
  for await (const snapshot of iterator) snapshots.push(snapshot);
  return snapshots;
}

describe('createVicoChatModelAdapter — data 帧', () => {
  it('把 data-notice 交给 onData，且不写进消息 content', async () => {
    const frames: VicoDataFrame[] = [];
    const started: string[] = [];
    const adapter = createVicoChatModelAdapter({
      transport: stubTransport([
        {type: 'text-start', runId: 'r1', payload: {id: 't1'}} as ChunkType,
        {type: 'text-delta', runId: 'r1', payload: {id: 't1', delta: 'hi'}} as ChunkType,
        {type: 'data-notice', data: {kind: 'context-compaction', phase: 'start', title: '压缩中'}},
        {type: 'text-end', runId: 'r1', payload: {id: 't1'}} as ChunkType,
        {type: 'finish', runId: 'r1', payload: {finishReason: 'stop', totalUsage: {}}} as ChunkType,
      ]),
      resolveThreadId: async () => 'thread-1',
      agentId: 'agent-1',
      onData: (frame) => frames.push(frame),
      onRunStart: (threadId) => started.push(threadId),
    });

    const snapshots = await drain(adapter, [
      {id: 'u1', role: 'user', content: [{type: 'text', text: '你好'}]},
    ] as never);

    expect(started).toEqual(['thread-1']);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.name).toBe('notice');
    expect(frames[0]?.type).toBe('data-notice');
    expect((frames[0]?.data as {title?: string})?.title).toBe('压缩中');

    // 通知帧不参与消息内容：最后一条快照只有文本 part
    const last = snapshots.at(-1);
    expect(last?.content.map((part) => part.type)).toEqual(['text']);
    expect(last?.status).toEqual({type: 'complete', reason: 'stop'});
  });
});
