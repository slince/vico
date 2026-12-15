// @vico/server - 个人主页路径约定测试

import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT_HOME_ROOT,
  agentHomeAbsolutePath,
  agentHomePath,
  agentSubDir,
  ensureAgentHome,
  isValidAgentId,
} from '../agent-home.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('agent-home', () => {
  it('默认根目录下拼接主页与子目录', () => {
    expect(AGENT_HOME_ROOT).toBe('~/vico/agents');
    expect(agentHomePath('agent-1')).toBe('~/vico/agents/agent-1');
    expect(agentSubDir('agent-1', 'skills')).toBe('~/vico/agents/agent-1/skills');
    expect(agentSubDir('agent-1', 'memory')).toBe('~/vico/agents/agent-1/memory');
  });

  it('自定义根目录时去掉尾部斜杠', () => {
    expect(agentSubDir('agent-1', 'skills', '/tmp/home/')).toBe('/tmp/home/agent-1/skills');
    expect(agentHomePath('agent-1', '/tmp/home/')).toBe('/tmp/home/agent-1');
  });

  it('agent id 校验挡住路径分隔符与空串', () => {
    expect(isValidAgentId('agent-1')).toBe(true);
    expect(isValidAgentId('A_b-9')).toBe(true);
    expect(isValidAgentId('../escape')).toBe(false);
    expect(isValidAgentId('a/b')).toBe(false);
    expect(isValidAgentId('')).toBe(false);
  });

  it('默认主页展开为绝对路径', () => {
    expect(agentHomeAbsolutePath('agent-1')).toBe(join(homedir(), 'vico', 'agents', 'agent-1'));
  });

  it('ensureAgentHome 幂等创建主页目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'vico-agenthome-'));
    tempDirs.push(root);

    const abs = ensureAgentHome('ke-fu-zhu-shou', root);
    expect(abs).toBe(join(root, 'ke-fu-zhu-shou'));
    expect(statSync(abs).isDirectory()).toBe(true);

    // 重复调用不抛错（幂等）
    expect(ensureAgentHome('ke-fu-zhu-shou', root)).toBe(abs);
  });
});