/**
 * Vico 框架工具集 — 暴露全局 agent 服务、Skill 列表与 ThreadStore 访问。
 *
 * 替代已废弃的 `vico.ts` 薄适配层：底层依赖（memory/thread/checkpoint/skills/runtime）
 * 均由 @vico/boot 容器装配，这里只做 AgentConfig 的全局 fallback 与 LRU 注册。
 */
import type {Agent, AgentConfig} from '@vico/agent';
import {createAgent} from '@vico/agent';
import type {ContextProcessor} from '@vico/context';
import type {Skill} from '@vico/skill';
import {createSkillTools, defineSkillLoader, SkillRegistry} from '@vico/skill';
import {ToolRegistry} from '@vico/tool';
import {loadAgentSkills} from '../agent/agent-skill-loader.js';
import type {ThreadStore} from '@vico/thread';
import {getContainer} from '../container.js';

/** 列出当前可用的全部 Skill（来自 boot 容器的 skills 注册表，动态 loader 在此刷新） */
export async function listSkills(): Promise<Skill[]> {
  return (await getContainer().resolve('skills')).listAll();
}

/**
 * 获取或注册 Agent 实例（不存在则创建，全局 LRU 缓存）。
 *
 * AgentConfig 未显式指定 tools/skills/memory/thread/checkpointStore/events 时，
 * fallback 到 boot 容器装配的全局实例，保持与旧 Vico 类一致的语义。
 * 上下文处理器额外从容器按 `agent.context-processor` 标签取出（与 config.processors 合并后注入）。
 */
export async function createIfAbsent(agentId: string, factory: () => Promise<AgentConfig>): Promise<Agent> {
  const c = getContainer();
  const runtime = c.get('agentRuntime');

  const existing = runtime.getAgent(agentId);
  if (existing) return existing;

  const config = await factory();
  const fs = c.get('filesystem')

  // 技能注册表：以容器 `skills` 为起点派生（共享 loader 状态），再把磁盘上的个人技能目录
  // 作为 dynamic loader 追加到副本上，于是「系统提示词的技能目录」「skill_list / skill_read 工具」
  // 「Agent.skills」共用同一份视图，`~/vico/agents/{id}/skills` 下新增或删除的技能在运行期立即可见。
  const personalSkills = defineSkillLoader(() => loadAgentSkills(agentId, { fs }), { dynamic: true });
  const skills =
    config.skills instanceof SkillRegistry
      ? config.skills.clone([personalSkills])
      : config.skills
        ? new SkillRegistry(config.skills, [personalSkills])
        : (await c.resolve('skills')).clone([personalSkills]);

  // 工具注册表：以容器 `tools` 为起点克隆一份（共享 loader 状态，不把 Agent 级工具写回容器），
  // 再追加按该 Agent 绑定 skills 构造的 skill 工具（skill 为 Agent 级子集，不能复用容器级工具）。
  let tools: ToolRegistry;
  if (config.tools instanceof ToolRegistry) {
    tools = config.tools;
  } else if (config.tools) {
    tools = new ToolRegistry(config.tools);
  } else {
    tools = (await c.resolve('tools')).clone();
    tools.registerAll(createSkillTools(skills, [], fs));
  }
  
  // 上下文处理器：调用方 config 追加 + 容器按 agent.context-processor 标签注入的扩展（如 fs-tool-selection）
  const processors = [
    ...(config.processors ?? []),
    ...c.getByTag<ContextProcessor>('agent.context-processor'),
  ];

  const agent = await createAgent({
    ...config,
    skills,
    tools,
    processors,
    memory: config.memory ?? c.get('memory'),
    thread: config.thread ?? c.get('thread'),
    checkpointStore: config.checkpointStore ?? c.get('checkpointStore'),
    events: config.events ?? c.get('events'),
  });
  runtime.register(agent);
  return agent;
}

/** 获取 boot 容器装配的全局 ThreadStore（thread 后端由 storage 配置决定） */
export function getThreadStore(): ThreadStore {
  return getContainer().get('thread');
}
