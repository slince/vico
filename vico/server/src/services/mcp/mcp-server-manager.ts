// @vico/mcp-server - MCP server 运行时配置管理（DB 为准，热灌进连接池）

import {eq} from 'drizzle-orm';
import {v4 as uuid} from 'uuid';
import type {McpClientManager, McpProbeResult, McpServerConfig} from '@vico/mcp';
import {probeMcpServer} from '@vico/mcp';
import {schema} from '../../db/db.js';
import type {AppDb} from '../../db/db.js';

const {mcp_servers, agent_mcp_servers} = schema;

/** 传输配置（与 `@vico/mcp` 的 transport 结构一致，存 JSON） */
export type McpTransportInput =
  | {type: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string}
  | {type: 'http'; url: string; headers?: Record<string, string>};

/** 新建 / 更新 MCP server 的入参 */
export interface McpServerInput {
  name: string;
  enabled?: boolean;
  transport: McpTransportInput;
}

/** 对外暴露的 server 视图（含连接状态，不含内部时间戳以外的细节） */
export interface McpServerView {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpTransportInput;
  ownerId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** DB 行类型（drizzle 推断） */
type McpServerRow = typeof mcp_servers.$inferSelect;

/**
 * MCP server 配置服务。
 *
 * 配置以 DB 为准：`server.config.yaml` 的 `mcp.servers` 只是首次部署的兜底，
 * 一旦库里有了记录就完全由本服务驱动。每次写操作后调用 {@link sync}，
 * 把最新清单热灌进连接池（`McpClientManager.reconfigure`），无需重启进程。
 */
export class McpServerManager {
  constructor(
    private readonly db: AppDb,
    private readonly client: McpClientManager | undefined,
    private readonly logger: {info: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void},
  ) {}

  /** 全部 server（按创建时间升序） */
  async list(): Promise<McpServerView[]> {
    const rows = await this.db.select().from(mcp_servers).orderBy(mcp_servers.created_at);
    return rows.map(toView);
  }

  /** 取单条；不存在返回 undefined */
  async get(id: string): Promise<McpServerView | undefined> {
    const [row] = await this.db.select().from(mcp_servers).where(eq(mcp_servers.id, id));
    return row ? toView(row) : undefined;
  }

  /** 新建。名字唯一，冲突时抛错（由路由层转成 409） */
  async create(input: McpServerInput, ownerId: string | null = null): Promise<McpServerView> {
    const existing = await this.findByName(input.name);
    if (existing) throw new Error(`MCP server 名称已存在：${input.name}`);

    const now = Date.now();
    const row: McpServerRow = {
      id: uuid(),
      name: input.name,
      enabled: input.enabled === false ? 0 : 1,
      transport: JSON.stringify(input.transport),
      owner_id: ownerId,
      created_at: now,
      updated_at: now,
    };
    await this.db.insert(mcp_servers).values(row);
    await this.sync();
    this.logger.info({server: row.name}, 'MCP server 已创建');
    return toView(row);
  }

  /**
   * 更新。`name` 可改，但要重新校验唯一。
   *
   * 改完统一 `sync()`：`reconfigure` 内部按 name 做增量，
   * 只有真正变化的 server 会重连，没改的保持现有连接。
   */
  async update(id: string, patch: Partial<McpServerInput>): Promise<McpServerView> {
    const current = await this.get(id);
    if (!current) throw new Error('MCP server 不存在');

    if (patch.name && patch.name !== current.name) {
      const clash = await this.findByName(patch.name);
      if (clash) throw new Error(`MCP server 名称已存在：${patch.name}`);
    }

    const now = Date.now();
    await this.db
      .update(mcp_servers)
      .set({
        ...(patch.name !== undefined ? {name: patch.name} : {}),
        // 改配置时把旧 name 的服务断开：直接改名会让 reconfigure 视为「删一个加一个」
        ...(patch.enabled !== undefined ? {enabled: patch.enabled ? 1 : 0} : {}),
        ...(patch.transport !== undefined ? {transport: JSON.stringify(patch.transport)} : {}),
        updated_at: now,
      })
      .where(eq(mcp_servers.id, id));

    const next = await this.get(id);
    if (!next) throw new Error('MCP server 不存在');
    await this.sync();
    return next;
  }

  /** 删除并按新清单重配 */
  async delete(id: string): Promise<void> {
    await this.db.delete(mcp_servers).where(eq(mcp_servers.id, id));
    await this.sync();
  }

  /**
   * 试连一个配置（可以是未保存的表单数据）。
   *
   * 走独立的一次性连接，不触碰连接池，因此用户填错不会影响正在为模型服务的 server。
   */
  async test(input: McpServerInput): Promise<McpProbeResult> {
    return probeMcpServer({name: input.name, transport: input.transport});
  }

  /**
   * 把 DB 清单灌进连接池。
   *
   * 容器未启用 MCP（`mcp` token 为 undefined）时只记日志不报错：
   * 此时配置可以正常维护，等部署配置打开后自动生效。
   */
  async sync(): Promise<void> {
    if (!this.client) {
      this.logger.warn({}, 'MCP 能力未启用（mcp.enabled=false），配置已保存但不会建立连接');
      return;
    }
    const servers = await this.toServerConfigs();
    await this.client.reconfigure(servers);
  }

  /** DB 中的启用项 → `@vico/mcp` 的配置结构 */
  async toServerConfigs(): Promise<McpServerConfig[]> {
    const rows = await this.db
      .select()
      .from(mcp_servers)
      .where(eq(mcp_servers.enabled, 1))
      .orderBy(mcp_servers.created_at);
    return rows.map((row) => ({
      name: row.name,
      enabled: true,
      transport: parseTransport(row.transport),
    }));
  }

  /** 供 Agent 级可见范围使用：按 id 取已启用 server 的名字 */
  async namesByIds(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.select().from(mcp_servers);
    const wanted = new Set(ids);
    return rows.filter((row) => wanted.has(row.id) && row.enabled === 1).map((row) => row.name);
  }

  /** Agent 绑定后校验：这些 id 必须都存在 */
  async existingIds(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.select({id: mcp_servers.id}).from(mcp_servers);
    const known = new Set(rows.map((row) => row.id));
    return ids.filter((id) => known.has(id));
  }

  /**
   * 该 Agent 绑定的 server id 列表（按绑定顺序稳定输出）。
   *
   * 空数组表示「未做任何绑定」——调用方据此决定是全体可见还是全都不可见。
   */
  async listForAgent(agentId: string): Promise<string[]> {
    const rows = await this.db
      .select()
      .from(agent_mcp_servers)
      .where(eq(agent_mcp_servers.agent_id, agentId));
    return rows.map((row) => row.server_id);
  }

  /**
   * 覆盖式设置某 Agent 的绑定（先删后插，单事务语义由调用方在一次请求内完成）。
   *
   * @param agentId - Agent ID
   * @param serverIds - 允许该 Agent 使用的 server id；去重后写入
   */
  async setAgentServers(agentId: string, serverIds: string[]): Promise<void> {
    const unique = [...new Set(serverIds)];
    await this.db.delete(agent_mcp_servers).where(eq(agent_mcp_servers.agent_id, agentId));
    if (unique.length > 0) {
      await this.db
        .insert(agent_mcp_servers)
        .values(unique.map((serverId) => ({agent_id: agentId, server_id: serverId})));
    }
  }

  /**
   * 该 Agent 可见的 MCP server 名字。
   *
   * 返回 `undefined` 表示「不限制」（从未绑定过任何 server，默认全部可见），
   * 返回数组表示只允许这些名字（可能是空数组 = 一个都不可见，比如绑定的 server 全被停用）。
   */
  async serverNamesForAgent(agentId: string): Promise<string[] | undefined> {
    const ids = await this.listForAgent(agentId);
    if (ids.length === 0) return undefined;
    return this.namesByIds(ids);
  }

  private async findByName(name: string): Promise<McpServerRow | undefined> {
    const [row] = await this.db.select().from(mcp_servers).where(eq(mcp_servers.name, name));
    return row;
  }
}

/** DB 行 → 对外视图（解析 JSON 传输配置） */
function toView(row: McpServerRow): McpServerView {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    transport: parseTransport(row.transport),
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 解析 transport JSON。
 *
 * 脏数据（人工改库改坏）不该让整个列表 500：退化成一条连不上的 stdio 配置，
 * 状态里会显示 error，用户在界面上直接改掉即可。
 */
function parseTransport(raw: string): McpTransportInput {
  try {
    const parsed = JSON.parse(raw) as McpTransportInput;
    if (parsed && (parsed.type === 'stdio' || parsed.type === 'http')) return parsed;
  } catch {
    /* fallthrough */
  }
  return {type: 'stdio', command: '', args: []};
}
