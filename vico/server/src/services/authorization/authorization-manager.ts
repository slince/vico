import { eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { schema, type AppDb } from '../../db/db.js';
import { account, user } from '../../db/auth-schema.js';
import { hashPassword } from '../../lib/password.js';
import {
  ALL_PERMISSIONS,
  GRANTABLE_PERMISSIONS,
  isPermissionKey,
  type PermissionKey,
} from './permissions.js';
import type { CreateUserInput, RoleEntry, RoleInput, UserEntry, UserUpdateInput } from './types.js';

const { roles, user_roles } = schema;

/** 业务错误：携带 HTTP 状态码，供路由层映射响应 */
export class AuthorizationError extends Error {
  constructor(public status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

/**
 * 解析角色存储的 permissions JSON 字符串，非法/脏数据回退为空数组。
 * @param raw 数据库中的 permissions 字符串
 */
function parsePermissions(raw: string | null | undefined): PermissionKey[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((k): k is PermissionKey => typeof k === 'string' && isPermissionKey(k));
  } catch {
    return [];
  }
}

/** 校验并白名单化权限清单，剔除非法 key */
function sanitizePermissions(permissions: string[]): PermissionKey[] {
  const seen = new Set<PermissionKey>();
  for (const key of permissions) {
    if (isPermissionKey(key) && !seen.has(key)) seen.add(key);
  }
  return [...seen];
}

/**
 * 授权服务：角色 CRUD、成员角色绑定、成员资料/密码更新、当前用户权限并集计算。
 *
 * 内置超级管理员（`user.role === 'admin'`）不落 roles 表，权限在代码层特判为全量。
 */
export class AuthorizationManager {
  constructor(private readonly db: AppDb) {}

  /** 角色列表，附带每个角色绑定的用户数 */
  async listRoles(): Promise<RoleEntry[]> {
    const db = this.db;
    const [roleRows, bindings] = await Promise.all([
      db.select().from(roles).all(),
      db.select().from(user_roles).all(),
    ]);
    const countByRole = new Map<string, number>();
    for (const b of bindings) {
      countByRole.set(b.role_id, (countByRole.get(b.role_id) ?? 0) + 1);
    }
    return roleRows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      permissions: parsePermissions(r.permissions),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      userCount: countByRole.get(r.id) ?? 0,
    }));
  }

  /** 按 ID 取角色，不存在返回 null */
  async getRole(id: string): Promise<RoleEntry | null> {
    const row = await this.db.select().from(roles).where(eq(roles.id, id)).get();
    if (!row) return null;
    const bindings = await this.db.select().from(user_roles)
      .where(eq(user_roles.role_id, id)).all();
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      permissions: parsePermissions(row.permissions),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      userCount: bindings.length,
    };
  }

  /** 新建角色；权限必须落在可授予清单内（admin-only 项不可被自定义角色勾选） */
  async createRole(input: RoleInput): Promise<RoleEntry> {
    const name = input.name.trim();
    if (!name) throw new AuthorizationError(400, '角色名不能为空');
    const permissionKeys = sanitizePermissions(
      input.permissions.filter((p) => (GRANTABLE_PERMISSIONS as readonly string[]).includes(p)),
    );

    const id = uuid();
    const now = Date.now();
    await this.db.insert(roles).values({
      id,
      name,
      description: input.description.trim(),
      permissions: JSON.stringify(permissionKeys),
      created_at: now,
      updated_at: now,
    }).run();
    return (await this.getRole(id))!;
  }

  /** 编辑角色；不存在返回 null */
  async updateRole(id: string, input: RoleInput): Promise<RoleEntry | null> {
    const existing = await this.db.select().from(roles).where(eq(roles.id, id)).get();
    if (!existing) return null;
    const name = input.name.trim();
    if (!name) throw new AuthorizationError(400, '角色名不能为空');
    const permissionKeys = sanitizePermissions(
      input.permissions.filter((p) => (GRANTABLE_PERMISSIONS as readonly string[]).includes(p)),
    );

    await this.db.update(roles).set({
      name,
      description: input.description.trim(),
      permissions: JSON.stringify(permissionKeys),
      updated_at: Date.now(),
    }).where(eq(roles.id, id)).run();
    return (await this.getRole(id))!;
  }

  /**
   * 删除角色；已绑定给成员时禁止删除（需先解绑）。
   * @throws AuthorizationError 409 角色仍被使用；404 角色不存在
   */
  async deleteRole(id: string): Promise<void> {
    const existing = await this.db.select().from(roles).where(eq(roles.id, id)).get();
    if (!existing) throw new AuthorizationError(404, '角色不存在');
    const bindings = await this.db.select().from(user_roles)
      .where(eq(user_roles.role_id, id)).all();
    if (bindings.length > 0) {
      throw new AuthorizationError(409, '该角色已分配给成员，请先解绑后再删除');
    }
    await this.db.delete(roles).where(eq(roles.id, id)).run();
  }

  /** 取某用户绑定的角色 ID 列表 */
  async getRoleIdsByUser(userId: string): Promise<string[]> {
    const rows = await this.db.select().from(user_roles)
      .where(eq(user_roles.user_id, userId)).all();
    return rows.map((r) => r.role_id);
  }

  /** 替换用户的角色绑定（先清旧关联，再批量写入；忽略不存在的角色 ID） */
  async setUserRoles(userId: string, roleIds: string[]): Promise<void> {
    const db = this.db;
    const validRoles = await db.select({ id: roles.id }).from(roles)
      .where(inArray(roles.id, roleIds)).all();
    const validIds = new Set(validRoles.map((r) => r.id));
    const filtered = [...new Set(roleIds)].filter((rid) => validIds.has(rid));

    await db.delete(user_roles).where(eq(user_roles.user_id, userId)).run();
    if (filtered.length > 0) {
      await db.insert(user_roles).values(
        filtered.map((role_id) => ({ user_id: userId, role_id })),
      ).run();
    }
  }

  /** 新建普通成员（默认角色 user，不绑定自定义角色）；用户名/邮箱查重 */
  async createUser(input: CreateUserInput): Promise<UserEntry> {
    const db = this.db;
    const dupUsername = await db.select({ id: user.id }).from(user)
      .where(eq(user.username, input.username)).get();
    if (dupUsername) throw new AuthorizationError(409, '用户名已存在');
    const dupEmail = await db.select({ id: user.id }).from(user)
      .where(eq(user.email, input.email)).get();
    if (dupEmail) throw new AuthorizationError(409, '邮箱已存在');

    const now = new Date();
    const userId = uuid();
    const displayName = input.name?.trim() || input.username;
    const hash = await hashPassword(input.password);
    await db.insert(user).values({
      id: userId,
      name: displayName,
      email: input.email,
      emailVerified: false,
      username: input.username,
      displayUsername: displayName,
      role: 'user',
      createdAt: now,
      updatedAt: now,
    }).run();
    await db.insert(account).values({
      id: uuid(),
      userId,
      accountId: userId,
      providerId: 'credential',
      password: hash,
      createdAt: now,
      updatedAt: now,
    }).run();

    const all = await this.listUsersWithRoles();
    return all.find((u) => u.id === userId)!;
  }

  /** 成员列表，附带每个成员绑定的角色 ID 与角色名 */
  async listUsersWithRoles(): Promise<UserEntry[]> {
    const db = this.db;
    const [userRows, bindings, roleRows] = await Promise.all([
      db.select().from(user).all(),
      db.select().from(user_roles).all(),
      db.select().from(roles).all(),
    ]);
    const roleNameById = new Map(roleRows.map((r) => [r.id, r.name]));
    const rolesByUser = new Map<string, string[]>();
    for (const b of bindings) {
      const list = rolesByUser.get(b.user_id) ?? [];
      list.push(b.role_id);
      rolesByUser.set(b.user_id, list);
    }
    return userRows.map((u) => {
      const roleIds = rolesByUser.get(u.id) ?? [];
      return {
        id: u.id,
        username: u.username,
        displayUsername: u.displayUsername,
        name: u.name,
        email: u.email,
        role: u.role ?? 'user',
        roleIds,
        roleNames: roleIds.map((rid) => roleNameById.get(rid) ?? rid),
        createdAt: u.createdAt.toISOString(),
      };
    });
  }

  /**
   * 更新成员资料 / 邮箱 / 密码 / 角色。
   * 用户名不可改；密码留空表示不重置；邮箱需查重（排除自身）。
   * @returns 更新后的成员；不存在返回 null
   */
  async updateUser(id: string, input: UserUpdateInput): Promise<UserEntry | null> {
    const db = this.db;
    const existing = await db.select().from(user).where(eq(user.id, id)).get();
    if (!existing) return null;

    if (input.email !== undefined) {
      const email = input.email.trim();
      if (!email) throw new AuthorizationError(400, '邮箱不能为空');
      const dup = await db.select({ id: user.id }).from(user)
        .where(eq(user.email, email)).get();
      if (dup && dup.id !== id) throw new AuthorizationError(409, '邮箱已被其他账号占用');
    }

    const name = input.name?.trim();
    const email = input.email?.trim();
    await db.update(user).set({
      ...(name !== undefined ? { name, displayUsername: name } : {}),
      ...(email !== undefined ? { email } : {}),
      updatedAt: new Date(),
    }).where(eq(user.id, id)).run();

    // 重置密码：写入 credential 凭证（存在则更新，不存在则插入）
    if (input.password) {
      const hash = await hashPassword(input.password);
      const credential = await db.select().from(account)
        .where(eq(account.userId, id)).get();
      if (credential) {
        await db.update(account).set({ password: hash, updatedAt: new Date() })
          .where(eq(account.userId, id)).run();
      } else {
        await db.insert(account).values({
          id: uuid(),
          userId: id,
          accountId: id,
          providerId: 'credential',
          password: hash,
          createdAt: new Date(),
          updatedAt: new Date(),
        }).run();
      }
    }

    if (input.roleIds !== undefined) {
      await this.setUserRoles(id, input.roleIds);
    }

    const all = await this.listUsersWithRoles();
    return all.find((u) => u.id === id) ?? null;
  }

  /**
   * 计算用户最终可见权限。
   * 内置 admin 返回全量；普通用户取其绑定角色权限的并集。
   */
  async getUserPermissions(userId: string, role: string): Promise<PermissionKey[]> {
    if (role === 'admin') return [...ALL_PERMISSIONS];
    const bindings = await this.db.select().from(user_roles)
      .where(eq(user_roles.user_id, userId)).all();
    if (bindings.length === 0) return [];
    const roleRows = await this.db.select().from(roles)
      .where(inArray(roles.id, bindings.map((b) => b.role_id))).all();
    const merged = new Set<PermissionKey>();
    for (const r of roleRows) {
      for (const p of parsePermissions(r.permissions)) merged.add(p);
    }
    return [...merged];
  }
}
