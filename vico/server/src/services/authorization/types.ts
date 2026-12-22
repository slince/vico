import type { PermissionKey } from './permissions.js';

/** 角色列表条目（含绑定用户数） */
export interface RoleEntry {
  id: string;
  name: string;
  description: string;
  permissions: PermissionKey[];
  createdAt: number;
  updatedAt: number;
  /** 绑定到该角色的用户数 */
  userCount: number;
}

/** 角色新建 / 编辑入参 */
export interface RoleInput {
  name: string;
  description: string;
  permissions: string[];
}

/** 成员列表条目（叠加其绑定角色） */
export interface UserEntry {
  id: string;
  username: string | null;
  displayUsername: string | null;
  name: string;
  email: string;
  /** 内置角色标记：admin / user */
  role: string;
  roleIds: string[];
  roleNames: string[];
  createdAt: string;
}

/** 成员资料更新入参（用户名不可改；密码留空表示不重置） */
export interface UserUpdateInput {
  name?: string;
  email?: string;
  password?: string;
  roleIds?: string[];
}

/** 新建成员入参 */
export interface CreateUserInput {
  username: string;
  name?: string;
  email: string;
  password: string;
}
