/**
 * AgentHomeProcessor — 注入 Agent 个人主页说明。
 *
 * 每个 Agent 都有一份独立的主页目录 `~/vico/agents/{agent-id}`：主页本身与其下的
 * `skills/` 归该 Agent 所有，可自由创建、修改、删除。处理器在每次模型调用前把这段
 * 说明拼进系统提示词，让模型知道自己的空间定位与写权限边界。
 *
 * 通过容器 `agent.context-processor` 标签注入（见 services-provider），与默认管道之外的
 * 其它扩展处理器同构；Agent 身份取自 `ctx.agent.id`，因此单实例即可服务所有 Agent。
 */
import { Priority, type ContextProcessor, type ModelRequestContext } from '@vico/context';
import type { Next } from '@vico/utils';
import { expandHome } from '../lib/path.js';

/** Agent 个人主页根目录（`~` 形式，供提示词展示） */
export function agentHomePath(agentId: string): string {
  return `~/vico/agents/${agentId}`;
}

export class AgentHomeProcessor implements ContextProcessor {
  readonly name = 'agent-home';
  /** 紧跟基础系统提示词（HIGH-100）之后、其它扩展之前 */
  readonly priority = Priority.HIGH - 80;

  async handle(ctx: ModelRequestContext, next: Next): Promise<void> {
    const agentId = ctx.agent.id;
    if (!agentId) {
      await next();
      return;
    }

    const home = expandHome(agentHomePath(agentId));

    ctx.systemPrompt.registerSection('agent-home', [
      '## Your personal home',
      `Your personal home directory is \`${agentHomePath(agentId)}\` (absolute path: \`${home}\`). ` +
        'It is your own space, separate from every other agent.',
      `- \`${home}/skills\` is your personal skill directory: skills stored there belong to you alone. ` +
        'You have write permission for everything under your home — you may create, edit, move, or delete files and directories there, including `skills/`.',
      '- Keep your personal notes, scratch files, and self-authored skills inside your home. ' +
        "Do not modify other agents' home directories or unrelated shared paths unless the user explicitly asks you to.",
    ]);

    await next();
  }
}