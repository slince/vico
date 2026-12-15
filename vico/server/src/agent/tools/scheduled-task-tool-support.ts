/**
 * 定时任务工具的共享部分 — 依赖声明、身份解析与小工具函数。
 *
 * 三个工具（`list_scheduled_tasks` / `create_scheduled_task` 的新建与更新分支）
 * 都要用同一套「用户从哪来」「Agent 怎么校验」的规则，放在这里避免各写一份。
 *
 * 定位是 **server 级**：依赖 drizzle 表（`scheduled_tasks`）、`scheduled/service.ts`
 * 与 server 的 Manager，属于应用层能力，不进 `@vico/tool` 的 `basicTools`。
 */
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../services/agent/agent-manager.js';
import type { AgentDetail } from '../../services/agent/types.js';
import type { ThreadManager } from '../../services/thread/thread-manager.js';
import type { DeliveryInput } from '../../scheduled/schema.js';
import * as scheduledService from '../../scheduled/service.js';

/** 每个用户允许的定时任务条数上限（防模型被诱导无限建任务） */
export const MAX_TASKS_PER_USER = 20;

/** 未显式命名时，从提示词里截一个任务名 */
const DERIVED_NAME_MAX = 24;

/** 定时任务服务子集（默认取真实实现，测试可注入桩） */
export type ScheduledTaskService = Pick<
  typeof scheduledService,
  'listTasks' | 'getTask' | 'createTask' | 'updateTask' | 'pauseTask' | 'resumeTask'
>;

/** 只读工具依赖（由容器注入，工具自身不触碰全局容器） */
export interface ScheduledTaskToolDeps {
  /** 把 agent_id 翻译成名字 */
  agentManager: AgentManager;
  /** 覆盖定时任务服务实现，仅测试使用 */
  service?: ScheduledTaskService;
}

/** 写入工具依赖：额外需要校验「投递到已有会话」的归属 */
export interface CreateScheduledTaskToolDeps extends ScheduledTaskToolDeps {
  /** 校验目标会话存在且归属当前用户 */
  threadManager: ThreadManager;
}

/** 运行上下文里解析出的用户与 Agent 归属 */
export interface ToolScope {
  userId: string;
  /** 当前对话所属 Agent，作为新建任务的默认执行者 */
  agentId: string;
}

/**
 * 从工具执行上下文解析写入身份。
 *
 * @param ctx - 工具执行上下文
 * @returns 当前会话所属用户与 Agent
 * @throws 会话未绑定用户/缺少 Agent 时抛可读错误，绝不兜底成全局任务
 */
export function resolveScope(ctx: ToolCallContext): ToolScope {
  const thread = ctx.session?.thread;
  const userId = thread?.userId;
  if (!userId) {
    throw new Error('当前会话未绑定用户，无法管理定时任务');
  }
  const agentId = thread?.agentId;
  if (!agentId) {
    throw new Error('当前会话缺少 Agent 上下文，无法创建定时任务');
  }
  return { userId, agentId };
}

/**
 * 从提示词派生任务名：取首行、压掉多余空白、按长度截断。
 *
 * @param prompt - 任务提示词
 * @returns 任务名
 */
export function deriveName(prompt: string): string {
  const firstLine = prompt.trim().split('\n')[0]?.trim() ?? '';
  if (!firstLine) return '定时任务';
  return firstLine.length > DERIVED_NAME_MAX
    ? `${firstLine.slice(0, DERIVED_NAME_MAX)}…`
    : firstLine;
}

/**
 * 校验 Agent 存在并取回详情。
 *
 * @param deps - 工具依赖
 * @param agentId - 待校验的 Agent ID
 * @returns Agent 详情
 * @throws Agent 不存在时抛可读错误
 */
export async function assertAgentAccessible(
  deps: ScheduledTaskToolDeps,
  agentId: string,
): Promise<AgentDetail> {
  const agent = await deps.agentManager.getById(agentId);
  if (!agent) {
    throw new Error('所选 Agent 不存在');
  }
  return agent;
}

/**
 * 解析投递方式，并校验目标会话归属当前用户。
 *
 * @param deps - 写入工具依赖
 * @param userId - 当前用户
 * @param delivery - 入参给出的投递方式；未给出时新建会话
 * @returns 落库用的 delivery_mode 与 target_thread_id
 * @throws 目标会话不存在或不属于当前用户时抛可读错误
 */
export async function resolveDelivery(
  deps: CreateScheduledTaskToolDeps,
  userId: string,
  delivery: DeliveryInput | undefined,
): Promise<{ deliveryMode: 'new-thread' | 'existing-thread'; targetThreadId: string | null }> {
  if (delivery?.mode !== 'existing-thread') {
    return { deliveryMode: 'new-thread', targetThreadId: null };
  }

  const thread = await deps.threadManager.getById(userId, delivery.threadId, { limit: 1 });
  if (!thread) {
    throw new Error('所选会话不存在或无权访问');
  }
  return { deliveryMode: 'existing-thread', targetThreadId: delivery.threadId };
}
