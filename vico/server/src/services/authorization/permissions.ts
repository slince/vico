/**
 * 菜单权限 key 契约 — 前后端共享同一套命名。
 *
 * 权限分两组：主菜单（侧边栏一级）与设置页二级子菜单。
 * `settings.users` / `settings.roles` 仅内置超级管理员可见，不进入自定义角色可勾选清单。
 */

/** 主菜单权限 key（侧边栏一级导航） */
export const MAIN_MENU_PERMISSIONS = [
  'dashboard',
  'apps',
  'tasks',
  'agents',
  'chat',
] as const;

/** 设置页二级子菜单权限 key（可授予自定义角色） */
export const SETTINGS_PERMISSIONS = [
  'settings.general',
  'settings.models',
  'settings.threads',
  'settings.skills',
  'settings.mcp',
  'settings.knowledge',
] as const;

/** 仅内置 admin 可见的权限项，不出现在角色勾选清单里 */
export const ADMIN_ONLY_PERMISSIONS = [
  'settings.users',
  'settings.roles',
] as const;

/** 全部合法权限 key */
export const ALL_PERMISSIONS = [
  ...MAIN_MENU_PERMISSIONS,
  ...SETTINGS_PERMISSIONS,
  ...ADMIN_ONLY_PERMISSIONS,
] as const;

export type PermissionKey = (typeof ALL_PERMISSIONS)[number];

/** 可在自定义角色中勾选的权限（剔除 admin-only 项） */
export const GRANTABLE_PERMISSIONS = [
  ...MAIN_MENU_PERMISSIONS,
  ...SETTINGS_PERMISSIONS,
] as const;

/**
 * 判断一个权限 key 是否合法。
 * @param key 待校验的权限标识
 */
export function isPermissionKey(key: string): key is PermissionKey {
  return (ALL_PERMISSIONS as readonly string[]).includes(key);
}
