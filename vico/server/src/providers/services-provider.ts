/**
 * server 业务服务 provider — 把业务 Manager 与工具依赖按依赖拓扑装配进容器。
 *
 * 全部依赖在 register 阶段以懒工厂绑定（`get` 递归触发构建）；各服务类已彻底
 * 构造注入（含 db/client 连接），不再有模块级单例。db/client 连接由 bootstrap()
 * 显式注入后，在此被各服务按需 get。
 */
import { getAuth } from '../auth/get-auth.js';
import { AgentFactory } from '../lib/agent-factory.js';
import { AgentManager } from '../services/agent/agent-manager.js';
import { McpServerManager } from '../services/mcp/mcp-server-manager.js';
import { AgentMemoryService } from '../services/agent/agent-memory.js';
import { ModelManager } from '../services/model/model-manager.js';
import { ThreadManager } from '../services/thread/thread-manager.js';
import { KnowledgeManager } from '../services/knowledge/knowledge-manager.js';
import { StorageManager } from '../services/knowledge/storage-manager.js';
import { DocumentManager } from '../services/knowledge/document-manager.js';
import { RAGManager } from '../lib/rag-manager.js';
import { TerminalSessionManager } from '@vico/terminal';
import { AGENT_TOOL_TAG } from '@vico/boot';
import type { ContextProcessor } from '@vico/context';
import { AgentPersonalProcessor } from '../agent/agent-personal-processor.js';
import { ExecutionEnvProcessor } from '../agent/execution-env-processor.js';
import { loadAgentSkills } from '../agent/agent-skill-loader.js';
import { loadAgentMemory } from '../agent/agent-memory-loader.js';
import { weatherTool } from '../agent/tools/weather-tool.js';
import { createCreateAgentTool } from '../agent/tools/create-agent-tool.js';
import { createListAgentsTool } from '../agent/tools/list-agents-tool.js';
import { createCreateScheduledTaskTool } from '../agent/tools/create-scheduled-task-tool.js';
import { createListScheduledTasksTool } from '../agent/tools/list-scheduled-tasks-tool.js';
import { meta, providers } from '../llm/providers/index.js';
import type { ServerServiceProvider } from '../tokens.js';
import { AppManager } from '../apps/app-manager.js';
import {  CardCompiler } from '../cards/compiler.js';
import { CardRegistry } from '../cards/registry.js';
import { AuthorizationManager } from '../services/authorization/authorization-manager.js';
import { ExecDeviceManager } from '../services/exec/exec-device-manager.js';
import { ExecHub } from '../services/exec/exec-hub.js';
import { appsSchema, cardsSchema } from '../config/schemas.js';

export const servicesProvider: ServerServiceProvider = {
  register(c) {
    // 轻应用 / 卡片配置段由本域 provider 声明，供 appManager、cardRegistry 工厂通过 getConfig 读取
    c.registerConfig('apps', appsSchema);
    c.registerConfig('cards', cardsSchema);

    // 认证实例（懒加载 betterAuth，首次 get 时才初始化连接）
    c.register('auth', () => getAuth());

    c.register('modelManager', ({ get }) => new ModelManager(get('db')));

    c.register('documentManager', ({ get }) => new DocumentManager(get('db')));

    c.register('storageManager', ({ getConfig }) => new StorageManager(getConfig('file_storage')));

    c.register('ragManager', ({ get, getConfig }) =>
      new RAGManager(
        get('db'),
        get('client'),
        get('vectorStore'),
        get('embedder'),
        getConfig('rag'),
        get('logger'),
      ));

    c.register('agentManager', ({ get }) =>
      new AgentManager(
        get('db'),
        get('modelManager'),
        get('workspace'),
      ));

    // 语义记忆读写：实例延迟到首次调用再取，后端未启用（semantic: none）时保持 undefined
    c.register('agentMemory', ({ get }) =>
      new AgentMemoryService(() => get('memory').semantic, get('db'), get('agentManager')));

    // 异步工厂：skills / tools 是异步服务（首次解析会扫盘并加载 loader），在此一次性解析成实例
    c.register('agentFactory', async ({ get, resolve, resolveByTag, getConfig }) =>
      new AgentFactory(
        get('agentManager'),
        {
          runtime: get('agentRuntime'),
          filesystem: get('filesystem'),
          memory: get('memory'),
          thread: get('thread'),
          checkpointStore: get('checkpointStore'),
          events: get('events'),
          skills: await resolve('skills'),
          tools: await resolve('tools'),
          // 按标签解析：处理器本身可能是异步服务，这里统一走 resolveByTag
          contextProcessors: await resolveByTag<ContextProcessor>('agent.context-processor'),
          // MCP 未启用时 `mcp` token 为 undefined，Agent 装配就不挂 MCP loader
          mcp: get('mcp'),
          mcpServers: get('mcpServerManager'),
        },
        getConfig('memory'),
        getConfig('model'),
      ));

    c.register('threadManager', ({ get }) =>
      new ThreadManager(get('thread'), get('agentManager')));

    c.register('knowledgeManager', ({ get, getConfig }) =>
      new KnowledgeManager(
        get('db'),
        get('ragManager'),
        get('documentManager'),
        get('storageManager'),
        getConfig('upload'),
      ));

    // MCP server 配置（DB 为准）：注入连接池，写操作后热灌 reconfigure
    c.register('mcpServerManager', ({ get }) =>
      new McpServerManager(get('db'), get('mcp'), get('logger')));

    c.register('terminalSessionManager', ({ get }) => new TerminalSessionManager(get('logger')));

    // 远程执行环境：设备凭据（DB）+ 连接中枢（进程内注册表）
    c.register('execDeviceManager', ({ get }) => new ExecDeviceManager(get('db')));
    c.register('execHub', ({ get }) =>
      new ExecHub({ devices: get('execDeviceManager'), logger: get('logger') }));

    // 轻应用管理器：配置（apps 段）、数据库与日志全部由容器注入
    c.register('appManager', ({ get, getConfig }) =>
      new AppManager(get('db'), getConfig('apps'), get('logger')));

    // 卡片注册表 + 编译器：扫描仓库根 `cards/` 与 `~/vico/cards`，按需把卡片目录编译成 ESM
    c.register('cardRegistry', ({ get, getConfig }) =>
      new CardRegistry(getConfig('cards'), get('logger')));
    c.register('cardCompiler', ({ get, getConfig }) =>
      new CardCompiler(getConfig('cards'), get('logger')));

    // 授权服务：角色/成员角色绑定/成员资料密码更新/权限并集
    c.register('authorizationManager', ({ get }) => new AuthorizationManager(get('db')));

    // 打 agent.tool 标签：由 boot 的 tool-provider 收集进容器 tools 的 extraTools
    c.register('weatherTool', () => weatherTool, { tags: [AGENT_TOOL_TAG] });

    // Agent 个人空间（主页 + 技能 + 记忆）：打 agent.context-processor 标签，由 AgentFactory.createIfAbsent
    // 按标签取出注入每个 Agent。每轮扫描 `~/vico/agents/{id}/skills` 与 `memory`，分别叠加
    // 技能清单与记忆摘要；主页路径按 ctx.agent.id 在调用时解析，单实例复用。
    // 文件系统取自容器 `filesystem`，将来切换远程适配器时本处理器无需改动
    c.register(
      'agentPersonalProcessor',
      ({ get }) =>
        new AgentPersonalProcessor(
          (agentId) => loadAgentSkills(agentId, { fs: get('filesystem') }),
          (agentId) => loadAgentMemory(agentId, { fs: get('filesystem') }),
        ),
      { tags: ['agent.context-processor'] },
    );

    // 执行环境平台：会话可能跑在远端机器上（mac ↔ linux 的 CLI 差异会直接写错命令），
    // 这里只补充「目标机器是什么系统」这一条事实，路径仍由会话 workspace 决定。
    c.register(
      'executionEnvProcessor',
      ({ get }) => new ExecutionEnvProcessor((envId) => get('execHub').envOf(envId)),
      { tags: ['agent.context-processor'] },
    );

    // create_agent：policy=always（必须审批），依赖 Agent/模型访问入口
    c.register(
      'createAgentTool',
      ({ get }) => createCreateAgentTool({
        agentManager: get('agentManager'),
        modelManager: get('modelManager'),
      }),
      { tags: [AGENT_TOOL_TAG] },
    );

    // list_agents：只读，供模型在更新 Agent 前查询 agent_id
    c.register(
      'listAgentsTool',
      ({ get }) => createListAgentsTool({ agentManager: get('agentManager') }),
      { tags: [AGENT_TOOL_TAG] },
    );

    // 定时任务（server 级能力，不进 @vico/tool 的 basicTools）：
    // list 只读自动放行；create policy=always，落库前必须经用户审批
    c.register(
      'listScheduledTasksTool',
      ({ get }) => createListScheduledTasksTool({ agentManager: get('agentManager') }),
      { tags: [AGENT_TOOL_TAG] },
    );

    c.register(
      'createScheduledTaskTool',
      ({ get }) => createCreateScheduledTaskTool({
        agentManager: get('agentManager'),
        threadManager: get('threadManager'),
      }),
      { tags: [AGENT_TOOL_TAG] },
    );

    c.register('llmProviders', () => ({ meta, providers }));
  },
};
