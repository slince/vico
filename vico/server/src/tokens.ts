/**
 * server 业务层依赖 token 映射 — 在 framework `VicoTokens` 之上窄化连接类型并追加业务服务。
 *
 * `VicoTokens` 把 `db`/`client` 声明为 `unknown`（framework 不限定持久化后端）；server 固定
 * libsql 后端，在此窄化为 `AppDb`/`Client`，并登记全部业务 service、认证实例、天气工具与
 * LLM 厂商目录，供各处 `get('xxx')` / `resolve('xxx')` 类型安全取用。
 *
 * 本文件只做类型映射，全部依赖均用 `import type`（`typeof` 查询），运行时零导入，
 * 不与 `db → container` 链路形成循环。
 */
import type { Container, ServiceProvider } from '@vico/di';
import type { Client } from '@libsql/client';
import type { VicoTokens } from '@vico/boot';
import type { Tool } from '@vico/tool';
import type { ServerConfigKeys } from './config/schemas.js';
import type { AppDb } from './db/db.js';
import type { getAuth } from './auth/get-auth.js';
import type { AgentManager } from './services/agent/agent-manager.js';
import type { AgentMemoryService } from './services/agent/agent-memory.js';
import type { AgentFactory } from './lib/agent-factory.js';
import type { McpServerManager } from './services/mcp/mcp-server-manager.js';
import type { ModelManager } from './services/model/model-manager.js';
import type { ThreadManager } from './services/thread/thread-manager.js';
import type { KnowledgeManager } from './services/knowledge/knowledge-manager.js';
import type { StorageManager } from './services/knowledge/storage-manager.js';
import type { DocumentManager } from './services/knowledge/document-manager.js';
import type { RAGManager } from './lib/rag-manager.js';
import type { TerminalSessionManager } from '@vico/terminal';
import type { ExecDeviceManager } from './services/exec/exec-device-manager.js';
import type { ExecHub } from './services/exec/exec-hub.js';
import type { AppManager } from './apps/app-manager.js';
import type { CardCompiler } from './cards/compiler.js';
import type { CardRegistry } from './cards/registry.js';
import type { AuthorizationManager } from './services/authorization/authorization-manager.js';
import type { weatherTool } from './agent/tools/weather-tool.js';
import type { AgentPersonalProcessor } from './agent/agent-personal-processor.js';
import type { ExecutionEnvProcessor } from './agent/execution-env-processor.js';
import type { meta, providers } from './llm/providers/index.js';

/**
 * server token 映射：framework 核心抽象（继承自 `VicoTokens`）+ 应用层连接与业务服务。
 */
export interface ServerTokens extends VicoTokens {
  /** 持久化数据库连接（libsql drizzle，窄化自 VicoTokens 的 unknown） */
  db: AppDb;
  /** 向量表客户端（libsql Client，窄化自 VicoTokens 的 unknown） */
  client: Client;
  /** better-auth 实例（懒加载，首次 get 时初始化） */
  auth: ReturnType<typeof getAuth>;
  agentManager: AgentManager;
  /** Agent 语义记忆读写（面板手改记忆用） */
  agentMemory: AgentMemoryService;
  agentFactory: AgentFactory;
  /** MCP server 运行时配置（DB）与连接池同步 */
  mcpServerManager: McpServerManager;
  modelManager: ModelManager;
  threadManager: ThreadManager;
  knowledgeManager: KnowledgeManager;
  storageManager: StorageManager;
  documentManager: DocumentManager;
  ragManager: RAGManager;
  terminalSessionManager: TerminalSessionManager;
  /** 远程执行设备凭据（设备 token 签发 / 校验 / 吊销） */
  execDeviceManager: ExecDeviceManager;
  /** 远程执行环境中枢（daemon 连接注册表与归属绑定） */
  execHub: ExecHub;
  /** 轻应用管理器（扫描 apps、安装状态、后端路由分发与静态托管） */
  appManager: AppManager;
  /** 卡片注册表（扫描卡片目录，产出前端注册表） */
  cardRegistry: CardRegistry;
  /** 卡片编译器（web → ESM bundle，server → ESM 模块） */
  cardCompiler: CardCompiler;
  /** 授权服务：角色 CRUD、成员角色绑定、成员资料/密码更新、权限并集计算 */
  authorizationManager: AuthorizationManager;
  weatherTool: typeof weatherTool;
  /** create_agent 工具（policy=always，创建/更新 Agent 必须审批） */
  createAgentTool: Tool;
  /** list_agents 工具（只读，列出全部 Agent） */
  listAgentsTool: Tool;
  /** list_scheduled_tasks 工具（只读，列出当前用户的定时任务） */
  listScheduledTasksTool: Tool;
  /** create_scheduled_task 工具（policy=always，落库前必须审批） */
  createScheduledTaskTool: Tool;
  /** Agent 个人空间处理器（主页 + 技能 + 记忆；打 agent.context-processor 标签，按标签注入每个 Agent） */
  agentPersonalProcessor: AgentPersonalProcessor;
  /** 执行环境平台处理器（告诉模型命令跑在哪个系统上；同样按标签注入每个 Agent） */
  executionEnvProcessor: ExecutionEnvProcessor;
  llmProviders: { meta: typeof meta; providers: typeof providers };
}

/** server 容器类型（framework + 应用层配置段、ServerTokens 视角） */
export type ServerContainer = Container<ServerTokens, ServerConfigKeys>;

/** server provider 类型 */
export type ServerServiceProvider = ServiceProvider<ServerTokens, ServerConfigKeys>;
