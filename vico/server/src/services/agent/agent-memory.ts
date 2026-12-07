/**
 * Agent 语义记忆的读写服务 — 给面板提供「查看 / 手改」能力。
 *
 * 记忆本体由 `@vico/memory` 的 SemanticMemory 实现落库（当前实例是 LibSqlSemanticMemory，
 * 存 `vico_memory_entries` 表，按 (userId, agentId) 一行）。这里只做三件事：
 * 1. 取到语义记忆实例（未启用时返回 undefined，由路由转 501）；
 * 2. 一次性把旧主键格式（agent_id 为空）的历史记忆归到默认 Agent 名下；
 * 3. 供面板读写当前用户 × 当前 Agent 的记忆。
 */
import {sql} from 'drizzle-orm';

import type {VicoTokens} from '@vico/boot';
import type {AppDb} from '../../db/db.js';
import type {AgentManager} from './agent-manager.js';

/** 语义记忆接口类型 — 从容器 token 反推，避免 server 直接依赖 @vico/memory 包 */
type SemanticMemory = NonNullable<VicoTokens['memory']['semantic']>;

/** 记忆 Markdown 长度上限 — 面板手写场景足够，同时挡住异常大文本 */
const MAX_MEMORY_LENGTH = 200_000;

/** 记忆表名（由 @vico/memory-libsql 的迁移建立） */
const MEMORY_TABLE = 'vico_memory_entries';

export interface AgentMemorySnapshot {
  /** 当前记忆内容（Markdown），空字符串表示还没写过 */
  content: string;
  /** 空记忆时的默认模板，供面板当作占位与起始内容 */
  template: string;
  /** 是否已有实际内容 */
  exists: boolean;
}

/**
 * Agent 记忆服务。
 *
 * 依赖注入的是「取语义记忆实例的函数」而不是实例本身：`memory` 是懒工厂，
 * 接口第一次被调用时才需要真正构造；后端未启用时函数返回 undefined。
 */
export class AgentMemoryService {
  private migrated: Promise<void> | null = null;

  constructor(
    private readonly getSemantic: () => SemanticMemory | undefined,
    private readonly db: AppDb,
    private readonly agentManager: AgentManager,
  ) {}

  /** 语义记忆后端是否启用（memory.semantic = libsql 时才为 true） */
  isEnabled(): boolean {
    return this.getSemantic() !== undefined;
  }

  /**
   * 读取某个用户在指定 Agent 下的记忆。
   *
   * @param userId 当前登录用户
   * @param agentId Agent id
   */
  async read(userId: string, agentId: string): Promise<AgentMemorySnapshot> {
    const semantic = this.requireSemantic();
    await this.migrateLegacyRows();

    const content = await semantic.get(userId, {agentId});
    return {
      content,
      template: semantic.getTemplate(),
      exists: content.trim().length > 0,
    };
  }

  /**
   * 覆盖写入某个用户在指定 Agent 下的记忆。
   *
   * @param userId 当前登录用户
   * @param agentId Agent id
   * @param content 完整的 Markdown 内容（空串表示清空）
   */
  async write(userId: string, agentId: string, content: string): Promise<void> {
    const semantic = this.requireSemantic();
    if (content.length > MAX_MEMORY_LENGTH) {
      throw new Error('Memory content is too long');
    }

    await this.migrateLegacyRows();
    // 不传 workspace：LibSqlSemanticMemory 的语义是「缺省保留旧值」，
    // 避免面板手改把工具写入时记录的工作目录抹掉
    await semantic.set(userId, content, {agentId});
  }

  /** 取语义记忆实例，未启用时抛出可映射为 501 的错误 */
  private requireSemantic(): SemanticMemory {
    const semantic = this.getSemantic();
    if (!semantic) throw new Error('Semantic memory is disabled');
    return semantic;
  }

  /**
   * 把旧格式记忆归到默认 Agent 名下（幂等，每个进程只跑一次）。
   *
   * 早期语义记忆按「一个用户一个文件 / 一行」存储，主键没有 agent 段，
   * 对应行的 agent_id 为空。新逻辑按 (userId, agentId) 读写，若不迁移，
   * 这些历史记忆在面板里看起来会「消失」。归属目标取当前的默认 Agent。
   */
  private migrateLegacyRows(): Promise<void> {
    if (!this.migrated) {
      this.migrated = this.runLegacyMigration().catch((e) => {
        // 迁移失败不阻塞读写：下次调用重试，避免把整个面板卡死
        this.migrated = null;
        throw e;
      });
    }
    return this.migrated;
  }

  private async runLegacyMigration(): Promise<void> {
    const defaultAgent = await this.agentManager.getDefault();
    if (!defaultAgent) return;

    // 不用 drizzle 的 memory_entries 表（那是废弃的本地表），直接对 memory-libsql 建的表打补丁
    const table = sql.raw(MEMORY_TABLE);

    // ① 旧格式（没有 agent 段）的记忆归到默认 Agent
    await this.db.run(sql`
      UPDATE ${table}
      SET agent_id = ${defaultAgent.id}
      WHERE type = 'semantic'
        AND (agent_id IS NULL OR agent_id = '')
    `);

    // ② 同一 (用户, Agent) 若因历史原因存在多行，只保留内容最长的一行，
    //    否则下面统一主键时会撞主键，且 get 的 limit 1 可能读到旧行
    await this.db.run(sql`
      DELETE FROM ${table}
      WHERE type = 'semantic'
        AND rowid NOT IN (
          SELECT rowid FROM (
            SELECT rowid, ROW_NUMBER() OVER (
              PARTITION BY scope_id, coalesce(agent_id, '')
              ORDER BY length(content) DESC, created_at DESC
            ) AS rn
            FROM ${table}
            WHERE type = 'semantic'
          ) WHERE rn = 1
        )
    `);

    // ③ 主键统一成 user:{userId}:{agentId}:semantic —— set() 按主键查找后原地更新，
    //    主键不统一会导致「读到旧行、新写另起一行」的重复记忆
    await this.db.run(sql`
      UPDATE ${table}
      SET id = 'user:' || scope_id || ':' || agent_id || ':semantic'
      WHERE type = 'semantic'
        AND agent_id IS NOT NULL
        AND agent_id <> ''
        AND id <> 'user:' || scope_id || ':' || agent_id || ':semantic'
    `);
  }

  /** 清空某个用户在指定 Agent 下的记忆（供将来「重置」入口使用） */
  async clear(userId: string, agentId: string): Promise<void> {
    await this.write(userId, agentId, '');
  }
}