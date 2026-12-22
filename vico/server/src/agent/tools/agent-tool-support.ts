/**
 * Agent 工具的共享部分 — 工具执行上下文里的身份解析。
 *
 * 定位是 **server 级**：依赖 services/agent 的 Manager，属于应用层能力，不进 `@vico/tool`。
 *
 * 说明：工具会话上下文只携带 `thread.userId`，不携带角色；因此对话内工具按「自助归属」
 * 校验（私有 Agent 仅本人可改）。admin 跨用户查看/修改所有 Agent 的管理能力，
 * 只在 HTTP 路由层（`requireAdmin` + owner 校验）开放，不在对话工具内豁免。
 */
import type { ToolCallContext } from '@vico/tool';
import type { AgentCaller } from '../../services/agent/types.js';

/**
 * 从工具执行上下文解析写入身份。
 *
 * @param ctx - 工具执行上下文
 * @returns 当前会话所属用户；角色固定为 user（工具场景不做 admin 豁免）
 * @throws 会话未绑定用户时抛可读错误，绝不兜底成全局可写
 */
export function resolveAgentCaller(ctx: ToolCallContext): AgentCaller {
  const userId = ctx.session?.thread?.userId;
  if (!userId) {
    throw new Error('当前会话未绑定用户，无法管理 Agent');
  }
  return { userId, role: 'user' };
}
