// @vico/memory-mysql — MySQL/Drizzle-backed SemanticMemory implementation
import { eq, and } from 'drizzle-orm';
import type { MySql2Database } from 'drizzle-orm/mysql2';
import {
  DEFAULT_SEMANTIC_MEMORY_TEMPLATE,
  MEMORY_ENTRY_TYPE,
  SEMANTIC_MEMORY_SCOPE_TYPE,
  type SemanticMemory,
  type SemanticMemoryContext,
} from '@vico/memory';
import { memoryEntries } from './schema.js';
import type * as schema from './schema.js';

/** MysqlSemanticMemory construction options */
export interface MysqlSemanticMemoryOptions {
  /** Drizzle MySQL database instance (schema must include this package's tables) */
  db: MySql2Database<typeof schema>;
  /** Markdown template, uses default template if not provided */
  template?: string;
}

/** Parse the metadata column (JSON) into an object; fall back to {} for unexpected values */
function parseMetadata(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // not valid JSON: ignore, never block the write
    }
  }
  return {};
}

/**
 * Merge workspace into metadata.
 *
 * A missing workspace keeps the previous value: semantic memory is a long-lived fact store,
 * it should not be cleared by a write that happened without a workspace.
 */
function mergeWorkspace(
  previous: Record<string, unknown>,
  workspace?: string,
): Record<string, unknown> {
  return workspace === undefined ? previous : { ...previous, workspace };
}

/** MySQL-based semantic memory implementation — one row per (userId, agentId) */
export class MysqlSemanticMemory implements SemanticMemory {
  private db: MySql2Database<typeof schema>;
  private template: string;

  constructor(options: MysqlSemanticMemoryOptions) {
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
   * Replace the whole semantic memory content.
   *
   * Look the entry up by primary key first: update in place when it exists (merging metadata so
   * other keys survive), insert a new row only when it does not.
   */
  async set(scopeId: string, content: string, context: SemanticMemoryContext): Promise<void> {
    const id = this.entryId(scopeId, context.agentId);
    const now = Date.now();
    const existing = await this.findEntry(id);

    if (existing) {
      const metadata = mergeWorkspace(parseMetadata(existing.metadata), context.workspace);
      await this.db
        .update(memoryEntries)
        .set({ content, metadata, created_at: now })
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
      metadata: mergeWorkspace({}, context.workspace),
      importance: 0,
      created_at: now,
    });
  }

  getTemplate(): string {
    return this.template;
  }

  /** Primary key of the memory entry — sharded by agent within the same userId */
  private entryId(scopeId: string, agentId: string): string {
    return `user:${scopeId}:${agentId}:semantic`;
  }

  /** Read one entry by primary key (undefined when missing) */
  private async findEntry(entryId: string): Promise<{ metadata: unknown } | undefined> {
    const rows = await this.db
      .select({ metadata: memoryEntries.metadata })
      .from(memoryEntries)
      .where(eq(memoryEntries.id, entryId))
      .limit(1);
    return rows[0];
  }
}