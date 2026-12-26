import { sqliteTable, text, integer, real, primaryKey, unique, index } from 'drizzle-orm/sqlite-core';
// 引用 better-auth 管理的表（用于外键约束）
import { user } from './auth-schema.js';

/** 模型配置表 — LLM 模型配置 */
export const model_configs = sqliteTable('model_configs', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(),
  model_name: text('model_name').notNull(),
  api_key: text('api_key_encrypted').notNull(),
  base_url: text('base_url'),
  model_type: text('model_type').notNull().default('chat'),
  is_default: integer('is_default').notNull().default(0),
  context_window: integer('context_window'),
  max_output_tokens: integer('max_output_tokens'),
  /** 类型专属参数（JSON 字符串）：ASR 的语言、TTS 的音色/采样率/语速等；对话类模型恒为空 */
  params: text('params'),
  created_at: integer('created_at').notNull(),
});

/** Agent 定义表 */
export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** 头像图标 key（对应前端内置图标表，如 bot / sparkles / brain） */
  avatar_icon: text('avatar_icon').notNull().default('bot'),
  /** 头像底色 key（对应前端预设色板，如 slate / blue / violet） */
  avatar_color: text('avatar_color').notNull().default('slate'),
  system_prompt: text('system_prompt').notNull().default(''),
  model_id: text('model_id').notNull(),
  temperature: real('temperature').notNull().default(0.7),
  rag_mode: text('rag_mode').notNull().default('auto'),
  max_steps: integer('max_steps').notNull().default(10),
  kb_id: text('kb_id'),
  is_default: integer('is_default').notNull().default(0),
  enabled: integer('enabled').notNull().default(1),
  /** 归属用户 id；NULL = 系统全局 Agent（默认 Agent 与存量 Agent），全员可见 */
  owner_id: text('owner_id'),
  /** 是否共享：0 私有（仅 owner + admin 可见），1 共享（全员可见）；owner_id 为 NULL 时恒可见 */
  is_shared: integer('is_shared').notNull().default(0),
  /** 语音识别模型（model_configs.id，model_type=asr）；空 = 跟随该类型的全局默认 */
  voice_asr_model_id: text('voice_asr_model_id'),
  /** 语音合成模型（model_configs.id，model_type=tts）；空 = 跟随该类型的全局默认 */
  voice_tts_model_id: text('voice_tts_model_id'),
  /** 语音行为参数（JSON 字符串）：{ enabled, voice_id, speed, locale, style } */
  voice_config: text('voice_config'),
  /** 首页自定义卡片实例（JSON 字符串）：[{ id, type, config }]，顺序即展示顺序 */
  card_config: text('card_config'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

/** 知识库表 */
export const knowledge_bases = sqliteTable('knowledge_bases', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  source: text('source').notNull().default('upload'),
  skill_name: text('skill_name'),
  chunk_count: integer('chunk_count').notNull().default(0),
  created_at: integer('created_at').notNull(),
});

// chunks 表已移除 — 被 Mastra LibSQLVector 接管

/** 文档表 — 知识库中单个文件/URL/手动创建的文档记录 */
export const documents = sqliteTable('documents', {
  id: text('id').primaryKey(),
  kb_id: text('kb_id').notNull().references(() => knowledge_bases.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  file_type: text('file_type').notNull(),         // 'txt'|'md'|'pdf'|'docx'|'csv'|'html'|'url'|'manual'
  file_size: integer('file_size').notNull().default(0),
  file_hash: text('file_hash'),                    // SHA256，用于去重
  chunk_count: integer('chunk_count').notNull().default(0),
  status: text('status').notNull().default('pending'), // pending|parsing|indexing|ready|error
  error_msg: text('error_msg'),
  tags: text('tags').notNull().default('[]'),       // JSON 数组
  source: text('source').notNull().default('upload'), // upload|url|manual
  source_url: text('source_url'),
  metadata: text('metadata').notNull().default('{}'),
  path: text('path').notNull().default(''),
  storage_key: text('storage_key'),
  parent_id: text('parent_id'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (table) => ({
  kbIdx: index('idx_documents_kb_id').on(table.kb_id),
  kbFileUnq: unique('uq_documents_kb_file').on(table.kb_id, table.file_hash),
  pathIdx: index('idx_documents_kb_path').on(table.kb_id, table.path),
  parentIdx: index('idx_documents_parent_id').on(table.parent_id),
}));

/** Agent ↔ 知识库绑定关联表 */
export const agent_knowledge_bases = sqliteTable('agent_knowledge_bases', {
  agent_id: text('agent_id').notNull().references(() => agents.id),
  kb_id: text('kb_id').notNull().references(() => knowledge_bases.id),
  mode: text('mode').notNull().default('auto'),
}, (table) => ({
  pk: primaryKey({ columns: [table.agent_id, table.kb_id] }),
}));

// tool_call_logs 表已移除 — 被 Processor 审计日志接管
// token_usage_logs 表已移除 — 被 Processor Token 跟踪接管

/** 对话记录表 */
export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  agent_id: text('agent_id').notNull().references(() => agents.id),
  user_id: text('user_id').notNull().references(() => user.id),
  title: text('title').notNull().default(''),
  model_name: text('model_name').notNull(),
  message_count: integer('message_count').notNull().default(0),
  total_tokens: integer('total_tokens').notNull().default(0),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

/** 消息表 */
export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversation_id: text('conversation_id').notNull().references(() => conversations.id),
  role: text('role').notNull(),
  content: text('content').notNull(),
  tool_calls: text('tool_calls'),
  token_usage: integer('token_usage').notNull().default(0),
  created_at: integer('created_at').notNull(),
});

/** 记忆表 — 工作记忆和观察记忆共享，通过 type 字段区分 */
export const memory_entries = sqliteTable('memory_entries', {
  id: text('id').primaryKey(),
  user_id: text('user_id').notNull().default(''),
  type: text('type').notNull(),
  content: text('content').notNull(),
  importance: real('importance').notNull().default(0.5),
  created_at: integer('created_at').notNull(),
}, (table) => ({
  typeIdx: index('idx_me_type_imp').on(table.type, table.importance),
}));

/** 命令执行审批表 */
export const exec_approvals = sqliteTable('exec_approvals', {
  id: text('id').primaryKey(),
  agent_id: text('agent_id').notNull().references(() => agents.id),
  command: text('command').notNull(),
  status: text('status').notNull().default('pending'),
  created_at: integer('created_at').notNull(),
  resolved_at: integer('resolved_at'),
}, (table) => ({
  statusIdx: index('idx_ea_status').on(table.status),
}));

/**
 * Agent 主对话绑定表 — 每个用户在每个 Agent 下固定一条长期主对话。
 *
 * 首次进入 Agent 页面时创建会话并写入绑定，之后复用；
 * 会话被删除时由接口检测并重建，避免悬挂引用。
 */
export const agent_main_threads = sqliteTable('agent_main_threads', {
  user_id: text('user_id').notNull(),
  agent_id: text('agent_id').notNull(),
  thread_id: text('thread_id').notNull(),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.user_id, t.agent_id] }),
]);

/** Thread — 会话线程表 */
export const threads = sqliteTable('threads', {
  id: text('id').primaryKey(),
  agent_id: text('agent_id').notNull(),
  user_id: text('user_id'),
  title: text('title'),
  metadata: text('metadata'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

/** Thread — 对话轮次表 */
export const turns = sqliteTable('turns', {
  id: text('id').primaryKey(),
  thread_id: text('thread_id').notNull().references(() => threads.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('running'),
  steps: integer('steps').notNull().default(0),
  created_at: integer('created_at').notNull(),
});

/** Thread — 消息表 */
export const thread_messages = sqliteTable('thread_messages', {
  id: text('id').primaryKey(),
  thread_id: text('thread_id').notNull().references(() => threads.id, { onDelete: 'cascade' }),
  turn_id: text('turn_id').notNull().references(() => turns.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  content: text('content').notNull(),
  tool_calls: text('tool_calls'),
  tool_results: text('tool_results'),
  metadata: text('metadata'),
  created_at: integer('created_at').notNull(),
});

/**
 * 轻应用安装状态表 — 记录用户对文件系统轻应用的安装/启用状态。
 *
 * 只有存在记录且 installed=1 的应用才允许打开；enabled=0 表示保留安装但暂停
 * 路由注入与前端访问。应用清单本身来自 `~/vico/apps` 目录扫描，不落库。
 */
export const light_apps = sqliteTable('light_apps', {
  id: text('id').primaryKey(),
  installed: integer('installed').notNull().default(1),
  enabled: integer('enabled').notNull().default(1),
  installed_at: integer('installed_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

/**
 * 定时任务表 — 用户录入的自动化任务。
 *
 * 运行时机统一收敛成 cron：`schedule_type` + `schedule_config` 只用于前端回填表单，
 * 调度与计算下次运行一律以 `cron_expression` 为准。
 * `delivery_mode` 决定产物投递位置：new-thread 每次新建会话，existing-thread 投递到指定会话。
 */
export const scheduled_tasks = sqliteTable('scheduled_tasks', {
  id: text('id').primaryKey(),
  user_id: text('user_id').notNull().references(() => user.id),
  name: text('name').notNull(),
  prompt: text('prompt').notNull(),
  agent_id: text('agent_id').notNull().references(() => agents.id),
  schedule_type: text('schedule_type').notNull().default('daily'),
  schedule_config: text('schedule_config').notNull().default('{}'),
  cron_expression: text('cron_expression').notNull(),
  timezone: text('timezone').notNull().default('Asia/Shanghai'),
  delivery_mode: text('delivery_mode').notNull().default('new-thread'),
  /** 审批策略：无人值守只开放 readonly / full-access 两档（其它档需要人工批准） */
  approval_mode: text('approval_mode').notNull().default('readonly'),
  target_thread_id: text('target_thread_id'),
  status: text('status').notNull().default('active'),
  next_run_at: integer('next_run_at'),
  last_run_at: integer('last_run_at'),
  last_run_status: text('last_run_status'),
  last_run_error: text('last_run_error'),
  last_thread_id: text('last_thread_id'),
  run_count: integer('run_count').notNull().default(0),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (table) => ({
  userIdx: index('idx_scheduled_tasks_user').on(table.user_id),
  dueIdx: index('idx_scheduled_tasks_due').on(table.status, table.next_run_at),
}));

/**
 * 会话表 `vico_threads` 的只读映射。
 *
 * 这张表由 `@vico/thread` 的 LibSQL store 自己建表与维护（不在 drizzle 迁移里），
 * 这里只映射 id/title 两个字段，供定时任务执行记录 join 出会话标题。
 * 不导出到 schema-index.ts，避免 drizzle-kit 把它当成受管表生成迁移。
 */
export const thread_titles = sqliteTable('vico_threads', {
  id: text('id').primaryKey(),
  title: text('title'),
});

/**
 * 定时任务执行记录表 — 每次触发落一条，用于详情页回溯产出。
 *
 * `scheduled_tasks` 上只留最近一次的快照字段；完整历史在这里。
 * `thread_id` 不设外键：会话被删除后执行记录仍需保留（详情里显示为「会话已删除」）。
 */
/**
 * 自定义角色表 — 角色勾选菜单权限，再授予用户（多对多）。
 * 内置超级管理员不落本表：`user.role = 'admin'` 在代码层特判为全权限。
 */
export const roles = sqliteTable('roles', {
  id: text('id').primaryKey(),
  /** 角色名，如「只读成员」「运营」 */
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** 菜单权限 key 数组（JSON 字符串），如 ["dashboard", "chat", "settings.general"] */
  permissions: text('permissions').notNull().default('[]'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

/**
 * MCP server 表 — 运行时配置的 MCP 服务清单。
 *
 * `transport` 存 JSON 字符串，结构见 `@vico/mcp` 的 `McpServerConfig['transport']`：
 * `{ type: 'stdio', command, args?, env?, cwd? }` 或 `{ type: 'http', url, headers? }`。
 * 存放为 JSON 而非拆列，是因为两种传输的字段集合不重叠，拆列会得到一堆恒为空的列。
 *
 * `mcp.enabled`（部署配置）是总开关；本表的行只在总开关打开时才会被连。
 */
export const mcp_servers = sqliteTable('mcp_servers', {
  id: text('id').primaryKey(),
  /** 唯一名，工具名前缀 `mcp__{name}__` 取自它 */
  name: text('name').notNull(),
  enabled: integer('enabled').notNull().default(1),
  /** 传输配置（JSON 字符串） */
  transport: text('transport').notNull(),
  /** 归属用户；NULL = 全局（全员可见） */
  owner_id: text('owner_id'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (table) => ({
  nameUnq: unique('uq_mcp_servers_name').on(table.name),
  ownerIdx: index('idx_mcp_servers_owner').on(table.owner_id),
}));

/** Agent ↔ MCP server 绑定：决定该 Agent 能看到哪些 MCP 工具（无记录 = 全部可见） */
export const agent_mcp_servers = sqliteTable('agent_mcp_servers', {
  agent_id: text('agent_id').notNull().references(() => agents.id, { onDelete: 'cascade' }),
  server_id: text('server_id').notNull().references(() => mcp_servers.id, { onDelete: 'cascade' }),
}, (table) => ({
  pk: primaryKey({ columns: [table.agent_id, table.server_id] }),
}));

/** 用户 ↔ 角色 多对多关联表（一个用户可叠加多个角色，权限取并集） */
export const user_roles = sqliteTable('user_roles', {
  user_id: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  role_id: text('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
}, (table) => ({
  pk: primaryKey({ columns: [table.user_id, table.role_id] }),
}));

export const scheduled_task_runs = sqliteTable('scheduled_task_runs', {
  id: text('id').primaryKey(),
  task_id: text('task_id').notNull().references(() => scheduled_tasks.id, { onDelete: 'cascade' }),
  user_id: text('user_id').notNull(),
  /** 本次产出所在会话；执行到建会话之前就失败时为 null */
  thread_id: text('thread_id'),
  status: text('status').notNull(),
  error: text('error'),
  /** 触发来源：定时到点 or 手动立即运行 */
  trigger: text('trigger').notNull().default('schedule'),
  started_at: integer('started_at').notNull(),
  finished_at: integer('finished_at').notNull(),
  duration_ms: integer('duration_ms').notNull().default(0),
}, (table) => ({
  taskIdx: index('idx_scheduled_task_runs_task').on(table.task_id, table.started_at),
}));

/**
 * 远程执行设备表 —— daemon 的身份凭据。
 *
 * token 只存 sha256：这张表一旦泄漏，攻击者也拿不到可用的 token；同时具备
 * 「可吊销」能力（`revoked_at`），这是把本机执行能力交给别人之后必须留的后门。
 *
 * `last_env_id` 记录 daemon 最近一次握手自报的 `envId`（形如 `host:mac`），
 * 用于在设备列表里展示「这台机器现在是不是在线」，不作为鉴权依据。
 */
export const exec_devices = sqliteTable('exec_devices', {
  id: text('id').primaryKey(),
  /** 用户可改的展示名，缺省取主机名 */
  name: text('name').notNull(),
  /** token 的 sha256（hex），明文只在创建时返回一次 */
  token_hash: text('token_hash').notNull(),
  owner_id: text('owner_id').notNull(),
  /** 最近一次握手上报的环境 id；从未连上为 null */
  last_env_id: text('last_env_id'),
  /** 最近一次握手时间（毫秒） */
  last_seen_at: integer('last_seen_at'),
  created_at: integer('created_at').notNull(),
  /** 吊销时间；非 null 即为已吊销，事后审计用 */
  revoked_at: integer('revoked_at'),
}, (table) => ({
  tokenUnq: unique('uq_exec_devices_token').on(table.token_hash),
  ownerIdx: index('idx_exec_devices_owner').on(table.owner_id),
}));
