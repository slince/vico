/**
 * 全局共享数据模型声明。
 *
 * 类型字段与后端 API 返回结构一一对应。
 */

/** Agent — 对应 `/api/v1/agents` 列表项，数据来自 agents 表 */
export interface Agent {
  /** 主键，UUID 字符串 */
  id: string;
  /** Agent 名称，允许中文 */
  name: string;
  /** 是否为默认 Agent（1=是，0=否），全局只有一个默认 Agent */
  is_default: number;
  /** 归属用户 id；null/缺省 = 系统全局 Agent */
  owner_id?: string | null;
  /** 是否共享给其他成员（1=共享，0=私有）；系统全局恒可见 */
  is_shared: number;
  /** 当前登录用户是否为归属人（后端派生） */
  is_owner?: boolean;
  /**
   * 默认工作区绝对路径 —— Agent 个人主页（`~/vico/agents/{id}` 展开后）。
   *
   * 新建会话时后端会把它写进 `thread.metadata.workspace`，
   * 所以「绑定的工作区 === 本字段」即该 Agent 自己的会话，而不是外部工作区。
   */
  workspace?: string;
  /** 解析后的 LLM 模型信息（来自 model_configs），列表接口返回；无模型时缺省 */
  llm?: {
    provider: string;
    model: string;
    context_window: number | null;
    max_output_tokens: number | null;
  };
  /** 首页自定义卡片实例（服务端由 `card_config` 解析而来），顺序即展示顺序 */
  cards?: {
    id: string;
    type: string;
    config: Record<string, unknown>;
  }[];
}

/** 会话 — 对应 `/api/v1/threads/:id` 返回 */
export interface Thread {
  /** 主键，UUID 字符串 */
  id: string;
  /** 所属 Agent ID，对应 agents 表主键 */
  agentId: string;
  /** 会话标题，首次对话后由系统自动生成 */
  title: string;
  /** 创建时间，Unix 毫秒时间戳 */
  createdAt: number;
  /** 最后更新时间，Unix 毫秒时间戳 */
  updatedAt: number;
  /**
   * 会话元数据（后端原样透传）。
   *
   * `metadata.workspace` 表示该会话绑定的工作区。经 Agent 创建的会话会兜底写入
   * Agent 个人主页（`~/vico/agents/{id}`），只有历史遗留或显式清空的会话才缺省；
   * 缺省即「未绑定」。
   */
  metadata?: { workspace?: string; [key: string]: unknown };
}

/**
 * 单条 assistant 消息的 token 用量明细（对齐后端 UsageMetrics 持久化结构）。
 * 各字段可能为 undefined（provider 未上报对应明细时）。
 */
export interface MessageUsage {
  inputTokens?: {
    total?: number;
    noCache?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  outputTokens?: {
    total?: number;
    text?: number;
    reasoning?: number;
  };
}
