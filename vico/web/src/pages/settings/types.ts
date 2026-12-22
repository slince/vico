/** 角色条目（含绑定用户数） */
export interface RoleEntry {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  createdAt: number;
  updatedAt: number;
  userCount: number;
}

/** 成员条目（叠加其绑定角色） */
export interface MemberEntry {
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
