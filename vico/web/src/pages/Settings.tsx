// 1. 第三方
import {useSearchParams} from 'react-router-dom';

// 2. Hooks
import {useAuth} from '@/hooks/use-auth';

// 3. 页面
import Threads from './Threads';
import Skills from './Skills';
import KnowledgeBases from './KnowledgeBases';
import McpServers from './settings/McpServers';

// 4. 页面子组件
import GeneralSettings from './settings/GeneralSettings';
import UserManagement from './settings/UserManagement';
import ModelManagement from './settings/ModelManagement';
import SettingsLayout, {SETTINGS_SECTIONS} from './settings/SettingsLayout';

/**
 * 设置页面壳
 *
 * 复用 SettingsLayout 渲染左侧分组导航 + 右侧内容，`?section=` deep-link。
 * 角色门控：按当前用户可见权限过滤 section；无权访问的 section 回退到 general。
 */
export default function Settings() {
  const { user, permissions } = useAuth();
  const [searchParams] = useSearchParams();

  // role 为自增列，不在 better-auth 的 User 类型里，此处做窄化断言
  const isAdmin = (user as { role?: string } | null)?.role === 'admin';

  const rawSection = searchParams.get('section') ?? 'general';
  // 校验 section 合法性并按权限门控，无权时回退到 general
  const section = SETTINGS_SECTIONS.some(
    (i) => i.value === rawSection && permissions.includes(i.permission),
  )
    ? rawSection
    : 'general';

  return (
    <SettingsLayout activeSection={section}>
      {section === 'general' && <GeneralSettings />}
      {section === 'users' && <UserManagement />}
      {section === 'models' && <ModelManagement isAdmin={isAdmin} />}
      {section === 'threads' && <Threads />}
      {section === 'skills' && <Skills />}
      {section === 'mcp' && <McpServers />}
      {section === 'knowledge' && <KnowledgeBases />}
    </SettingsLayout>
  );
}
