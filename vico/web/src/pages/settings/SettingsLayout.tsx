// 1. React
import { useMemo } from 'react';

// 2. Third-party
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Settings as SettingsIcon,
  Users,
  Cpu,
  MessageSquare,
  Bot,
  Puzzle,
  Database,
  Plug,
  type LucideIcon,
} from 'lucide-react';

// 3. Hooks
import { useAuth } from '@/hooks/use-auth';

// 4. Utils
import { cn } from '@/lib/utils';

/** 设置子页定义：供左侧导航渲染与 Settings 页 section 校验共用 */
export interface SettingsSection {
  value: string;
  labelKey: string;
  icon: LucideIcon;
  /** 可见所需的菜单权限 key（内置 admin 为全量） */
  permission: string;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { value: 'general', labelKey: 'general.tab', icon: SettingsIcon, permission: 'settings.general' },
  { value: 'users', labelKey: 'users.tab', icon: Users, permission: 'settings.users' },
  { value: 'models', labelKey: 'llm.tab', icon: Cpu, permission: 'settings.models' },
  { value: 'threads', labelKey: 'threads.tab', icon: MessageSquare, permission: 'settings.threads' },
  { value: 'skills', labelKey: 'skills.tab', icon: Puzzle, permission: 'settings.skills' },
  { value: 'mcp', labelKey: 'mcp.tab', icon: Plug, permission: 'settings.mcp' },
  { value: 'knowledge', labelKey: 'knowledge.tab', icon: Database, permission: 'settings.knowledge' },
];

interface SettingsLayoutProps {
  /** 当前高亮的 section 值 */
  activeSection: string;
  children: React.ReactNode;
}

/**
 * 设置页布局壳：左侧分组导航 + 右侧内容。
 *
 * 供 Settings 页及 Agent/Knowledge 详情页复用，保证详情页左侧也渲染设置菜单。
 * 菜单按当前用户权限过滤：内置 admin 全量，普通用户取角色权限并集。
 */
export default function SettingsLayout({ activeSection, children }: SettingsLayoutProps) {
  const { t } = useTranslation('settings');
  const { permissions } = useAuth();
  const navigate = useNavigate();

  const navItems = useMemo(
    () => SETTINGS_SECTIONS.filter((i) => permissions.includes(i.permission)),
    [permissions],
  );

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold tracking-tight">{t('title')}</h2>

      <div className="flex gap-6">
        <nav className="w-48 shrink-0 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => navigate(`/settings?section=${item.value}`)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                activeSection === item.value
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <item.icon size={14} />
              {t(item.labelKey)}
            </button>
          ))}
        </nav>

        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
