import { createBrowserRouter, Navigate, Outlet } from 'react-router-dom';
import { Layout } from '@/components/layout/Layout';
import { AuthProvider, useAuth } from '@/hooks/use-auth';
// 新版页面（shadcn/ui 重写）
import Login from '@/pages/Login';
import Dashboard from '@/pages/Dashboard';
import AppCenter from '@/pages/AppCenter';
import LightApp from '@/pages/LightApp';
import Agents from '@/pages/Agents';
import AgentChat from '@/pages/AgentChat';
import AgentDetail from '@/pages/AgentDetail';
import KnowledgeDetail from '@/pages/KnowledgeDetail';
import Settings from '@/pages/Settings';
import SettingsLayout from '@/pages/settings/SettingsLayout';
import Chat from '@/pages/Chat';
import ScheduledTasks from '@/pages/scheduled-tasks';
import ScheduledTaskDetail from '@/pages/scheduled-tasks/TaskDetail';

function AuthWrapper() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

/** 路由守卫 — 基于 better-auth session 状态（非 localStorage） */
function ProtectedRoute() {
  const { isAuthenticated, loading } = useAuth();
  if (loading) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <Layout />;
}

export const router = createBrowserRouter([
  {
    element: <AuthWrapper />,
    children: [
      { path: '/login', element: <Login /> },
      {
        element: <ProtectedRoute />,
        children: [
          // ===================== 新版路由（默认） =====================
          { index: true, element: <Navigate to="/dashboard" replace /> },
          { path: 'dashboard', element: <Dashboard /> },
          { path: 'apps', element: <AppCenter /> },
          { path: 'apps/:appId', element: <LightApp /> },
          { path: 'chat', element: <Chat /> },
          { path: 'chat/:threadId', element: <Chat /> },
          { path: 'tasks', element: <ScheduledTasks /> },
          { path: 'tasks/:id', element: <ScheduledTaskDetail /> },
          // Agent：列表 → 主对话 / 子会话 → 完整配置
          { path: 'agents', element: <Agents /> },
          { path: 'agents/:id', element: <AgentChat /> },
          { path: 'agents/:id/t/:threadId', element: <AgentChat /> },
          { path: 'agents/:id/config', element: <AgentDetail /> },
          { path: 'knowledge/:id', element: <SettingsLayout activeSection="knowledge"><KnowledgeDetail /></SettingsLayout> },
          { path: 'settings', element: <Settings /> },
        ],
      },
    ],
  },
]);
