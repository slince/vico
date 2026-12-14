// @vico/server - 个人主页路径约定测试

import { describe, expect, it } from 'vitest';
import { AGENT_HOME_ROOT, agentHomePath, agentSubDir, isValidAgentId } from '../agent-home.js';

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
});