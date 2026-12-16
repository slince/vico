import {describe, expect, it} from 'vitest';
import type {AgentMessage} from '@vico/model';
import {agentMessagesToThreadMessages} from './agent-message-to-thread-message.js';

/** 构造一条消息（usage 走 as 断言，测试只关心内容） */
function msg(partial: Record<string, unknown>): AgentMessage {
  return partial as unknown as AgentMessage;
}

/** 取消息的 part 列表（测试里只做浅层断言） */
function partsOf(message: {content?: unknown} | undefined): Array<Record<string, unknown>> {
  return (message?.content ?? []) as unknown as Array<Record<string, unknown>>;
}

/** 取消息 metadata */
function metadataOf(message: {metadata?: unknown} | undefined): Record<string, unknown> {
  return (message?.metadata ?? {}) as unknown as Record<string, unknown>;
}

describe('agentMessagesToThreadMessages', () => {
  it('user 消息沿用 AgentMessage 的 id，文本落到 text part', () => {
    const [user] = agentMessagesToThreadMessages([
      msg({id: 'm1', role: 'user', content: [{type: 'text', text: '你好'}]}),
    ]);
    expect(user?.id).toBe('m1');
    expect(user?.role).toBe('user');
    expect(user?.content).toEqual([{type: 'text', text: '你好'}]);
  });

  it('同一 turn 的多条 assistant 消息合并成一条，part 顺序保持不变', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', turnId: 'turn-1', content: [{type: 'text', text: '查一下'}]}),
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [
          {type: 'text', text: '1'},
          {type: 'tool-call', toolCallId: 'c1', toolName: 'agents', input: {}},
        ],
      }),
      msg({id: 't1', role: 'tool', turnId: 'turn-1', content: [{type: 'tool-result', toolCallId: 'c1', toolName: 'agents', output: {type: 'json', value: {total: 6}}}]}),
      msg({id: 'a2', role: 'assistant', turnId: 'turn-1', content: [{type: 'text', text: '共6个 agent'}]}),
    ]);

    // 一个 turn = user + 一条合并后的 assistant
    expect(messages).toHaveLength(2);
    const assistant = messages[1];
    expect(assistant?.id).toBe('turn:turn-1');
    expect(assistant?.role).toBe('assistant');
    expect(partsOf(assistant).map((p) => p.type)).toEqual(['text', 'tool-call', 'text']);
    expect(partsOf(assistant)[0]?.text).toBe('1');
    expect(partsOf(assistant)[1]?.result).toEqual({total: 6});
    expect(partsOf(assistant)[2]?.text).toBe('共6个 agent');
    expect(metadataOf(assistant).custom).toMatchObject({
      turnId: 'turn-1',
      sourceMessageIds: ['a1', 'a2'],
    });
  });

  it('合并后的每个 part 都有唯一 id（渲染侧靠它区分正文与活动）', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', turnId: 'turn-1', content: [{type: 'text', text: '查一下'}]}),
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [
          {type: 'reasoning', text: '想一下'},
          {type: 'text', text: '1'},
          {type: 'tool-call', toolCallId: 'c1', toolName: 'agents', input: {}},
        ],
      }),
      msg({id: 'a2', role: 'assistant', turnId: 'turn-1', content: [{type: 'text', text: '共6个 agent'}]}),
    ]);

    const parts = partsOf(messages[1]);
    const ids = parts.map((p) => p.id as string | undefined);
    // 每个 part 都有自己的 id，且互不相同
    expect(ids.filter((id) => typeof id === 'string')).toHaveLength(parts.length);
    expect(new Set(ids).size).toBe(parts.length);
    // 最后一段文本就是正文锚点，前面的文本必须能和它区分开
    expect(parts[1]?.id).not.toBe(parts[3]?.id);
  });

  it('不同 turn 各自产出一条 assistant 消息', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', turnId: 'turn-1', content: [{type: 'text', text: '第一轮'}]}),
      msg({id: 'a1', role: 'assistant', turnId: 'turn-1', content: [{type: 'text', text: 'a'}]}),
      msg({id: 'u2', role: 'user', turnId: 'turn-2', content: [{type: 'text', text: '第二轮'}]}),
      msg({id: 'a2', role: 'assistant', turnId: 'turn-2', content: [{type: 'text', text: 'b'}]}),
    ]);
    expect(messages.map((m) => m.id)).toEqual(['u1', 'turn:turn-1', 'u2', 'turn:turn-2']);
  });

  it('没有 turnId 的老数据按 user 消息切分 turn', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', content: [{type: 'text', text: '第一轮'}]}),
      msg({id: 'a1', role: 'assistant', content: [{type: 'text', text: 'a'}]}),
      msg({id: 'a2', role: 'assistant', content: [{type: 'text', text: 'b'}]}),
      msg({id: 'u2', role: 'user', content: [{type: 'text', text: '第二轮'}]}),
      msg({id: 'a3', role: 'assistant', content: [{type: 'text', text: 'c'}]}),
    ]);
    // turnId 缺失时用开启该 turn 的消息 id 兜底
    expect(messages.map((m) => m.id)).toEqual(['u1', 'turn:u1', 'u2', 'turn:u2']);
    expect(partsOf(messages[1]).map((p) => p.text)).toEqual(['a', 'b']);
  });

  it('assistant 的 reasoning/text/tool-call 各自成 part，argsText 为入参 JSON', () => {
    const [, assistant] = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', turnId: 'turn-1', content: [{type: 'text', text: 'hi'}]}),
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [
          {type: 'reasoning', text: '想一想'},
          {type: 'text', text: '我查一下'},
          {type: 'tool-call', toolCallId: 'c1', toolName: 'weather', input: {city: '南京'}},
        ],
      }),
    ]);
    expect(partsOf(assistant).map((p) => p.type)).toEqual(['reasoning', 'text', 'tool-call']);
    expect(partsOf(assistant)[2]).toMatchObject({
      toolCallId: 'c1',
      toolName: 'weather',
      argsText: '{"city":"南京"}',
      args: {city: '南京'},
    });
  });

  it('tool 消息的 tool-result 合回对应 tool-call part', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', turnId: 'turn-1', content: [{type: 'text', text: 'hi'}]}),
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [{type: 'tool-call', toolCallId: 'c1', toolName: 'weather', input: {}}],
      }),
      msg({
        id: 't1',
        role: 'tool',
        turnId: 'turn-1',
        content: [{type: 'tool-result', toolCallId: 'c1', toolName: 'weather', output: {type: 'json', value: {temp: 12}}}],
      }),
    ]);
    // tool 消息不产出独立气泡
    expect(messages).toHaveLength(2);
    expect(partsOf(messages[1])[0]?.result).toEqual({temp: 12});
    expect(messages[1]?.status).toEqual({type: 'complete', reason: 'stop'});
  });

  it('tool-result 为 error-text 时标 isError', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'a1', role: 'assistant', turnId: 'turn-1', content: [{type: 'tool-call', toolCallId: 'c1', toolName: 'x', input: {}}]}),
      msg({
        id: 't1',
        role: 'tool',
        turnId: 'turn-1',
        content: [{type: 'tool-result', toolCallId: 'c1', toolName: 'x', output: {type: 'error-text', value: 'boom'}}],
      }),
    ]);
    expect(partsOf(messages[0])[0]).toMatchObject({result: 'boom', isError: true});
  });

  it('待审批且未落结果的调用还原为 requires-action', () => {
    const [assistant] = agentMessagesToThreadMessages([
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [
          {type: 'tool-call', toolCallId: 'c1', toolName: 'shell', input: {cmd: 'ls'}},
          {type: 'tool-approval-request', approvalId: 'c1', toolCallId: 'c1'},
        ],
      }),
    ]);
    expect(assistant?.status).toEqual({type: 'requires-action', reason: 'tool-calls'});
    expect(partsOf(assistant)[0]?.approval).toEqual({id: 'c1', prompt: 'Approve tool "shell"?'});
  });

  it('已有 tool-result 的调用不再还原审批态', () => {
    const messages = agentMessagesToThreadMessages([
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [
          {type: 'tool-call', toolCallId: 'c1', toolName: 'shell', input: {}},
          {type: 'tool-approval-request', approvalId: 'c1', toolCallId: 'c1'},
        ],
      }),
      msg({id: 't1', role: 'tool', turnId: 'turn-1', content: [{type: 'tool-result', toolCallId: 'c1', toolName: 'shell', output: {type: 'text', value: 'ok'}}]}),
    ]);
    expect(messages[0]?.status).toEqual({type: 'complete', reason: 'stop'});
    expect(partsOf(messages[0])[0]?.approval).toBeUndefined();
  });

  it('多 step 用量只保留最后一个 step，turnId 与原始 id 落在 metadata.custom', () => {
    const [, assistant] = agentMessagesToThreadMessages([
      msg({id: 'u1', role: 'user', turnId: 'turn-1', content: [{type: 'text', text: 'hi'}]}),
      msg({
        id: 'a1',
        role: 'assistant',
        turnId: 'turn-1',
        content: [{type: 'text', text: '第一步'}],
        usage: {inputTokens: {total: 100}, outputTokens: {total: 10}},
      }),
      msg({
        id: 'a2',
        role: 'assistant',
        turnId: 'turn-1',
        content: [{type: 'text', text: '第二步'}],
        usage: {inputTokens: {total: 200}, outputTokens: {total: 20}},
      }),
    ]);
    const metadata = metadataOf(assistant);
    expect(metadata.steps).toEqual([{usage: {inputTokens: 200, outputTokens: 20}}]);
    expect(metadata.custom).toMatchObject({
      turnId: 'turn-1',
      usage: {inputTokens: {total: 200}, outputTokens: {total: 20}},
      sourceMessageIds: ['a1', 'a2'],
    });
  });

  it('system 消息不产出渲染消息', () => {
    const messages = agentMessagesToThreadMessages([
      msg({id: 'm11', role: 'system', turnId: 'turn-1', content: '压缩摘要'}),
    ]);
    expect(messages).toHaveLength(0);
  });
});
