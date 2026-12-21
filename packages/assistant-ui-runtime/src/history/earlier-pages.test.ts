import {ExportedMessageRepository} from '@assistant-ui/react';
import {describe, expect, it} from 'vitest';
import {mergeEarlierMessages} from './earlier-pages.js';

/** 造一条最简 assistant 消息（只关心 id 与 parentId 链） */
function message(id: string) {
  return {
    id,
    role: 'assistant' as const,
    content: [{type: 'text' as const, text: id}],
    createdAt: new Date(0),
  };
}

describe('mergeEarlierMessages', () => {
  it('更早页串成单链，当前首条挂到更早页末尾，headId 保持不变', () => {
    const current = ExportedMessageRepository.fromArray([message('c1'), message('c2')]);
    const merged = mergeEarlierMessages(current, [message('e1'), message('e2')]);

    expect(merged.messages.map((item) => item.message.id)).toEqual(['e1', 'e2', 'c1', 'c2']);
    expect(merged.messages.map((item) => item.parentId)).toEqual([null, 'e1', 'e2', 'c1']);
    expect(merged.headId).toBe(current.headId);
  });

  it('更早页为空时返回与原仓库等价的链', () => {
    const current = ExportedMessageRepository.fromArray([message('c1')]);
    const merged = mergeEarlierMessages(current, []);

    expect(merged.messages.map((item) => item.message.id)).toEqual(['c1']);
    expect(merged.messages[0]!.parentId).toBeNull();
  });

  it('保留当前仓库非根消息的分支信息', () => {
    const current = ExportedMessageRepository.fromBranchableArray(
      [
        {message: message('c1'), parentId: null},
        {message: message('c2'), parentId: 'c1'},
        // c3 是 c1 的另一个分支，parentId 指向 c1，不能被动到
        {message: message('c3'), parentId: 'c1'},
      ],
      {headId: 'c3'},
    );
    const merged = mergeEarlierMessages(current, [message('e1')]);

    const parentOf = (id: string) => merged.messages.find((item) => item.message.id === id)?.parentId;
    expect(parentOf('e1')).toBeNull();
    expect(parentOf('c1')).toBe('e1');
    expect(parentOf('c2')).toBe('c1');
    expect(parentOf('c3')).toBe('c1');
    expect(merged.headId).toBe('c3');
  });
});
