// @vico/exec-devices - 远程执行设备：token 签发、校验与吊销

import { createHash, randomBytes } from 'node:crypto';

import { and, eq, isNull } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';

import { schema } from '../../db/db.js';
import type { AppDb } from '../../db/db.js';

const { exec_devices } = schema;

/** token 前缀：便于在日志与命令行里一眼认出这是设备凭据，不是用户 session。 */
const TOKEN_PREFIX = 'vcdev_';

/** 对外暴露的设备视图（不含 token）。 */
export interface ExecDeviceView {
  id: string;
  name: string;
  ownerId: string;
  /** 最近一次握手自报的 envId；从未连上为 null */
  lastEnvId: string | null;
  lastSeenAt: number | null;
  createdAt: number;
  revokedAt: number | null;
}

/** 新建结果：明文 token 只在这里出现一次。 */
export interface ExecDeviceCreated extends ExecDeviceView {
  /** 明文 token，调用方必须立即展示给用户，服务端不再保存 */
  token: string;
}

/** 鉴权通过的设备身份。 */
export interface ExecDeviceAuth {
  deviceId: string;
  ownerId: string;
}

/**
 * 设备凭据服务。
 *
 * 安全取舍：
 *
 * - token 只存 sha256。这张表被读走也换不到可用凭据。
 * - 明文只在创建时返回一次，之后无法再取——要换只能吊销重建。
 * - 吊销是软删除（写 `revoked_at`），保留审计痕迹；校验时按「未吊销」过滤。
 */
export class ExecDeviceManager {
  constructor(private readonly db: AppDb) {}

  /** 某用户的设备列表（默认不含已吊销）。 */
  async list(ownerId: string, options?: { includeRevoked?: boolean }): Promise<ExecDeviceView[]> {
    const rows = options?.includeRevoked
      ? await this.db
          .select()
          .from(exec_devices)
          .where(eq(exec_devices.owner_id, ownerId))
          .orderBy(exec_devices.created_at)
      : await this.db
          .select()
          .from(exec_devices)
          .where(and(eq(exec_devices.owner_id, ownerId), isNull(exec_devices.revoked_at)))
          .orderBy(exec_devices.created_at);

    return rows.map(toView);
  }

  /**
   * 新建设备并签发 token。
   *
   * @param ownerId - 归属用户
   * @param name - 展示名（缺省由前端给，通常是主机名）
   * @returns 含明文 token 的视图
   */
  async create(ownerId: string, name: string): Promise<ExecDeviceCreated> {
    const token = `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
    const row = {
      id: uuid(),
      name,
      token_hash: hashToken(token),
      owner_id: ownerId,
      last_env_id: null,
      last_seen_at: null,
      created_at: Date.now(),
      revoked_at: null,
    };

    await this.db.insert(exec_devices).values(row);

    return { ...toView(row), token };
  }

  /**
   * 校验 token。
   *
   * @param token - 明文 token（来自 `Authorization: Bearer`）
   * @returns 通过时返回设备身份；否则 `undefined`
   */
  async authenticate(token: string): Promise<ExecDeviceAuth | undefined> {
    if (!token.startsWith(TOKEN_PREFIX)) return undefined;

    const [row] = await this.db
      .select()
      .from(exec_devices)
      .where(and(eq(exec_devices.token_hash, hashToken(token)), isNull(exec_devices.revoked_at)));

    if (!row) return undefined;
    return { deviceId: row.id, ownerId: row.owner_id };
  }

  /**
   * 记录一次成功握手。
   *
   * 只写「最近连上的是哪个环境」，不参与鉴权；失败不影响握手本身。
   *
   * @param deviceId - 设备 id
   * @param envId - 该 daemon 本次自报的环境 id
   */
  async touch(deviceId: string, envId: string): Promise<void> {
    await this.db
      .update(exec_devices)
      .set({ last_env_id: envId, last_seen_at: Date.now() })
      .where(eq(exec_devices.id, deviceId));
  }

  /**
   * 吊销设备。
   *
   * @param ownerId - 归属用户（只能吊销自己的设备）
   * @param deviceId - 设备 id
   * @returns 是否命中未吊销记录
   */
  async revoke(ownerId: string, deviceId: string): Promise<boolean> {
    const rows = await this.db
      .update(exec_devices)
      .set({ revoked_at: Date.now() })
      .where(
        and(
          eq(exec_devices.id, deviceId),
          eq(exec_devices.owner_id, ownerId),
          isNull(exec_devices.revoked_at),
        ),
      )
      .returning({ id: exec_devices.id });

    return rows.length > 0;
  }
}

/** 计算 token 摘要。 */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** DB 行 → 视图。 */
function toView(row: typeof exec_devices.$inferSelect): ExecDeviceView {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    lastEnvId: row.last_env_id ?? null,
    lastSeenAt: row.last_seen_at ?? null,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? null,
  };
}
