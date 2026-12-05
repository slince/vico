// @vico/memory-libsql — Drizzle-backed SemanticMemory implementation
import { eq, and } from 'drizzle-orm';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import {
  DEFAULT_SEMANTIC_MEMORY_TEMPLATE,
  MEMORY_ENTRY_TYPE,
  SEMANTIC_MEMORY_SCOPE_TYPE,
  type SemanticMemory,
  type SemanticMemoryContext,
} from '@vico/memory';
import { memoryEntries } from './schema.js';
import type * as schema from './schema.js';

/** LibSqlSemanticMemory 构造选项 */
export interface LibSqlSemanticMemoryOptions {
  /** Drizzle LibSQL 数据库实例（schema 需包含本包的表） */
  db: LibSQLDatabase<typeof schema>;
  /** Markdown 模板，未提供时使用默认模板 */
  template?: string;
}

/** 把 metadata 列（TEXT 存的 JSON）解析成对象；非法内容按空对象处理 */
function parseMetadata(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 存量 metadata 不是合法 JSON：忽略，不阻塞写入
  }
  return {};
}

/**
 * 把 workspace 合入 metadata。
 *
 * workspace 缺省时保留原值：语义记忆是跨 session 的长期事实，不因某次无工作区的写入被清空。
 */
function mergeWorkspace(
  previous: Record<string, unknown>,
  workspace?: string,
): Record<string, unknown> {
  return workspace === undefined ? previous : { ...previous, workspace };
}

/** LibSQL 版语义记忆实现 — 每个 (userId, agentId) 一行 */
export class LibSqlSemanticMemory implements SemanticMemory {
  private db: LibSQLDatabase<typeof schema>;
  private template: string;

  constructor(options: LibSqlSemanticMemoryOptions) {
    this.db = options.db;
    this.template = options.template ?? DEFAULT_SEMANTIC_MEMORY_TEMPLATE;
  }

  async get(scopeId: string, context: SemanticMemoryContext): Promise<string> {
    const rows = await this.db
      .select({ content: memoryEntries.content })
      .from(memoryEntries)
      .where(
        and(
          eq(memoryEntries.scope_type, SEMANTIC_MEMORY_SCOPE_TYPE),
          eq(memoryEntries.scope_id, scopeId),
          eq(memoryEntries.agent_id, context.agentId),
          eq(memoryEntries.type, MEMORY_ENTRY_TYPE.semantic),
        ),
      )
      .limit(1);
    return rows.length > 0 ? rows[0].content : '';
  }

  /**
   * 全量替换语义记忆内容。
   *
   * 先按主键查这条记忆：查到就地更新（metadata 与旧值合并，保留其它键），
   * 查不到才新建一行。
   */
  async set(scopeId: string, content: string, context: SemanticMemoryContext): Promise<void> {
    const id = this.entryId(scopeId, context.agentId);
    const now = Date.now();
    const existing = await this.findEntry(id);

    if (existing) {
      const metadata = mergeWorkspace(parseMetadata(existing.metadata), context.workspace);
      await this.db
        .update(memoryEntries)
        .set({ content, metadata: JSON.stringify(metadata), created_at: now })
        .where(eq(memoryEntries.id, id));
      return;
    }

    await this.db.insert(memoryEntries).values({
      id,
      thread_id: null,
      scope_type: SEMANTIC_MEMORY_SCOPE_TYPE,
      scope_id: scopeId,
      agent_id: context.agentId,
      type: MEMORY_ENTRY_TYPE.semantic,
      content,
      embedding: null,
      metadata: JSON.stringify(mergeWorkspace({}, context.workspace)),
      importance: 0,
      created_at: now,
    });
  }

  getTemplate(): string {
    return this.template;
  }

  /** 记忆条目主键 — 同一 userId 下按 agent 分片 */
  private entryId(scopeId: string, agentId: string): string {
    return `user:${scopeId}:${agentId}:semantic`;
  }

  /** 按主键读一条记忆（未命中返回 undefined） */
  private async findEntry(entryId: string): Promise<{ metadata: string | null } | undefined> {
    const rows = await this.db
      .select({ metadata: memoryEntries.metadata })
      .from(memoryEntries)
      .where(eq(memoryEntries.id, entryId))
      .limit(1);
    return rows[0];
  }
}