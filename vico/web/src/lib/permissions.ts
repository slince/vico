/**
 * 菜单权限 key 契约 — 与后端 `services/authorization/permissions.ts` 命名保持一致。
 *
 * 主菜单（侧边栏一级）与设置页二级子菜单两组；`settings.users` / `settings.roles`
 * 仅内置超级管理员可见，不进入自定义角色可勾选清单。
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

/** 主菜单权限 key → 侧边栏路由 */
export const MAIN_MENU_ROUTE_BY_PERMISSION: Record<string, string> = {
  dashboard: '/dashboard',
  apps: '/apps',
  tasks: '/tasks',
  agents: '/agents',
  chat: '/chat',
};

/** 设置 section 值 → 对应权限 key */
export const SETTINGS_PERMISSION_BY_SECTION: Record<string, string> = {
  general: 'settings.general',
  users: 'settings.users',
  models: 'settings.models',
  threads: 'settings.threads',
  skills: 'settings.skills',
  mcp: 'settings.mcp',
  knowledge: 'settings.knowledge',
};

/**
 * 判断某权限是否在给定权限集合内。
 * @param permissions 当前用户拥有的权限 key 集合
 * @param permission 待判定的权限 key
 */
export function hasPermission(permissions: string[], permission: string): boolean {
  return permissions.includes(permission);
}
