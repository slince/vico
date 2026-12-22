import { createContext, useContext, useState, useCallback, useEffect, type ReactNode } from 'react';
import { authClient } from '@/api/auth-client';
import { api } from '@/api/client';
import type { Session, User } from 'better-auth';

/** 当前登录用户信息 + 可见菜单权限 */
interface AuthContextType {
  user: User | null;
  session: Session | null;
  /** 可见菜单权限 key 集合；内置 admin 为全量，未绑角色为空 */
  permissions: string[];
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

/** /auth/me 返回结构 */
interface MeResponse {
  id: string;
  username?: string;
  role: string;
  permissions: string[];
}

/** 认证提供者 — 基于 better-auth session cookie，权限从 /auth/me 拉取 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  /** 拉取当前用户的角色与菜单权限 */
  const fetchMe = useCallback(async () => {
    try {
      const me = await api<MeResponse>('/auth/me');
      setPermissions(me.permissions ?? []);
    } catch {
      setPermissions([]);
    }
  }, []);

  // 挂载时检查 session 并拉取权限
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await authClient.getSession();
      if (!cancelled && !res.error && res.data) {
        setUser(res.data.user as User);
        setSession(res.data.session as Session);
      }
      await fetchMe();
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [fetchMe]);

  /** 用户名密码登录 */
  const login = useCallback(async (username: string, password: string) => {
    const { data, error } = await authClient.signIn.username({
      username,
      password,
    });
    if (error) throw new Error(error.message || '登录失败');

    // 登录后拉取完整 session 与权限
    const sessionRes = await authClient.getSession();
    if (sessionRes.data) {
      setUser(sessionRes.data.user as User);
      setSession(sessionRes.data.session as Session);
    }
    await fetchMe();
  }, [fetchMe]);

  /** 登出 */
  const logout = useCallback(async () => {
    await authClient.signOut().catch(() => {});
    setUser(null);
    setSession(null);
    setPermissions([]);
  }, []);

  return (
    <AuthContext.Provider value={{
      user,
      session,
      permissions,
      loading,
      login,
      logout,
      isAuthenticated: !!user,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
