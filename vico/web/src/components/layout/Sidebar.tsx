import {useEffect, useMemo, useState} from 'react';
import {NavLink, useLocation, useNavigate} from 'react-router-dom';
import {useTranslation} from 'react-i18next';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {OverlayScrollbarsComponent} from 'overlayscrollbars-react';
import type {PartialOptions} from 'overlayscrollbars';
import {useAuth} from '@/hooks/use-auth';
import {api} from '@/api/client';
import {AgentAvatar} from '@/components/agent-avatar';
import AgentEditDialog, {type EditableAgent} from '@/pages/agents/AgentEditDialog';
import CreateAgentDialog from '@/pages/agents/CreateAgentDialog';
import {AgentIconStrip} from '@/components/layout/agent-icon-strip';
import {AgentRunningMark} from '@/components/layout/agent-running-mark';
import {usePersistedState} from '@/hooks/use-persisted-state';
import {useChat} from '@/providers/chat-provider';
import {cn} from '@/lib/utils';
import {
  Bot,
  Cpu,
  Database,
  AppWindow,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  MessageSquare,
  PanelLeft,
  Puzzle,
  Settings as SettingsIcon,
  CalendarClock,
  ChevronDown,
  Loader2,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Users,
} from 'lucide-react';
import {toast} from 'sonner';
import {Button} from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Tooltip, TooltipContent, TooltipTrigger,} from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {ThreadList} from '@/components/assistant-ui/elements/thread-list.aui';

/** 会话列表 overlay 滚动条配置 — 悬浮不占布局宽度，滚动时浮现 */
const THREAD_LIST_SCROLL_OPTIONS: PartialOptions = {
  scrollbars: { autoHide: 'scroll' },
};

export function Sidebar() {
  const { user, logout, permissions } = useAuth();
  const { t } = useTranslation('sidebar');
  const location = useLocation();
  const { t: tSettings } = useTranslation('settings');
  const navigate = useNavigate();

  // Chat 全局状态 — 用于在 Chat 路由下渲染会话列表；hasRuntime 决定运行指示灯能否挂载
  const { isChatRoute, hasRuntime } = useChat();

  // 侧边栏折叠态持久化，下次进入沿用
  const [collapsed, setCollapsed] = usePersistedState<boolean>('sidebar_collapsed', false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const queryClient = useQueryClient();
  // 二级列表中正在编辑的 Agent — 非空时弹出编辑弹窗
  const [editingAgent, setEditingAgent] = useState<EditableAgent | null>(null);
  // 待删除确认的 Agent
  const [deleteTarget, setDeleteTarget] = useState<AgentMenuItem | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api(`/agents/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      setDeleteTarget(null);
    },
    onError: (err) => {
      toast.error(err.message);
      setDeleteTarget(null);
    },
  });
  // 「Agent」菜单 hover 的 + 快速创建
  const [createOpen, setCreateOpen] = useState(false);
  // 「Agent」二级列表是否展开 — 点击一级菜单可收起/展开
  const [agentsOpen, setAgentsOpen] = useState(false);

  const toggle = () => setCollapsed((prev) => !prev);

  const handleLogout = () => {
    setUserMenuOpen(false);
    logout();
  };

  // role 为自增列，不在 better-auth 的 User 类型里，此处做窄化断言
  const isAdmin = (user as { role?: string } | null)?.role === 'admin';

  const navItems = useMemo(() => [
    { to: '/dashboard', label: t('dashboard'), icon: LayoutDashboard, permission: 'dashboard' },
    { to: '/apps', label: t('apps'), icon: AppWindow, permission: 'apps' },
    { to: '/tasks', label: t('tasks'), icon: CalendarClock, permission: 'tasks' },
    { to: '/agents', label: t('agents'), icon: Bot, permission: 'agents' },
    { to: '/chat', label: t('chat'), icon: MessageCircle, permission: 'chat' },
  ].filter((i) => permissions.includes(i.permission)), [t, permissions]);

  // Agent 一级菜单下的二级列表 — 进入 /agents 路由时自动展开
  // /agents 已下线（落到 404），只有 /agents/:id 才算在 Agent 路由内
  const inAgentRoute = location.pathname.startsWith('/agents/');
  const currentAgentId = inAgentRoute
    ? location.pathname.split('/')[2] ?? ''
    : '';

  // 通过其它入口（如创建后跳转）进入 Agent 路由时，自动展开二级列表
  useEffect(() => {
    if (inAgentRoute) setAgentsOpen(true);
  }, [inAgentRoute]);

  const {data: agentList} = useQuery<AgentMenuItem[]>({
    queryKey: ['agents'],
    queryFn: () => api('/agents'),
    // 折叠态的头像带在任何路由下都要展示，故仅在侧边栏整体收窄时停用
    enabled: !collapsed,
    staleTime: 30_000,
  });

  // 设置子项列表，与 Settings 页左侧 nav 保持一致，按当前用户权限过滤
  const settingsItems = useMemo(() => [
    { value: 'general', label: tSettings('general.tab'), icon: SettingsIcon, permission: 'settings.general' },
    { value: 'users', label: tSettings('users.tab'), icon: Users, permission: 'settings.users' },
    { value: 'models', label: tSettings('llm.tab'), icon: Cpu, permission: 'settings.models' },
    { value: 'threads', label: tSettings('threads.tab'), icon: MessageSquare, permission: 'settings.threads' },
    { value: 'skills', label: tSettings('skills.tab'), icon: Puzzle, permission: 'settings.skills' },
    { value: 'knowledge', label: tSettings('knowledge.tab'), icon: Database, permission: 'settings.knowledge' },
  ].filter((i) => permissions.includes(i.permission)), [tSettings, permissions]);

  // 会话列表仅在 Chat 路由且未折叠时展示
  const showChatSection = isChatRoute && !collapsed;

  return (
    <aside
      className={cn(
        'border-r bg-sidebar text-sidebar-foreground flex flex-col shrink-0 transition-[width] duration-200 ease-in-out',
        collapsed ? 'w-16' : 'w-60',
      )}
    >
      {/* Header：logo 区 + 折叠切换按钮（收窄时仅显示 logo，悬停 logo 浮现展开按钮） */}
      <div className={cn(
        'group relative flex items-center border-b border-sidebar-border',
        collapsed ? 'justify-center p-2' : 'p-4',
      )}>
        {collapsed ? (
          <h1 className="text-lg font-bold transition-opacity group-hover:opacity-0">V</h1>
        ) : (
          <div className="flex-1 min-w-0">
            <h1 className="text-xl font-bold tracking-tight">Vico</h1>
            <p className="text-xs text-muted-foreground mt-1">{t('brandSubtitle')}</p>
          </div>
        )}

        {/* 收窄时按钮绝对定位覆盖 logo，仅 hover 浮现；展开时常驻右侧 */}
        <button
          onClick={toggle}
          title={collapsed ? (t('expand') ?? '展开菜单') : undefined}
          className={cn(
            collapsed
              ? 'absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100'
              : 'hover:bg-sidebar-accent rounded-md shrink-0 p-1.5',
          )}
        >
          <PanelLeft
            size={16}
            className={cn(
              'transition-transform duration-200',
              collapsed && 'rotate-180',
            )}
          />
        </button>
      </div>

      {/* Nav */}
      <nav className={cn('space-y-1', collapsed ? 'flex flex-col items-center p-2' : 'p-3', !showChatSection && 'flex-1')}>
        {navItems.map(({ to, label, icon: Icon }) => {
          const link = (
            <NavLink
              to={to}
              className={({ isActive }) =>
                cn(
                  'text-sm transition-colors cursor-pointer',
                  collapsed
                    ? 'flex items-center justify-center h-10 w-10 rounded-lg'
                    : 'flex items-center gap-3 px-3 py-2 rounded-md',
                  isActive
                    ? 'bg-black/5 dark:bg-white/5 text-sidebar-accent-foreground font-medium'
                    : 'text-sidebar-foreground hover:bg-black/5 dark:hover:bg-white/5',
                )
              }
            >
              <Icon size={18} className="shrink-0 block" />
              {!collapsed && label}
            </NavLink>
          );

          if (collapsed) {
            // Agent 没有独立页面了，折叠态点图标 = 展开侧边栏并露出二级列表
            const trigger =
              to === '/agents' ? (
                <button
                  type="button"
                  onClick={() => {
                    setCollapsed(false);
                    setAgentsOpen(true);
                  }}
                  className={cn(
                    'flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-sm transition-colors',
                    inAgentRoute
                      ? 'bg-black/5 text-sidebar-accent-foreground dark:bg-white/5'
                      : 'text-sidebar-foreground hover:bg-black/5 dark:hover:bg-white/5',
                  )}
                >
                  <Icon size={18} className="shrink-0 block" />
                </button>
              ) : (
                link
              );

            return (
              <Tooltip key={to} delayDuration={300}>
                <TooltipTrigger asChild>{trigger}</TooltipTrigger>
                <TooltipContent side="right">{label}</TooltipContent>
              </Tooltip>
            );
          }

          if (to !== '/agents') return <div key={to}>{link}</div>;

          // 「Agent」行：折叠态在标签右侧铺一条可滑动的头像带，展开态在下方列二级列表
          return (
            <div key={to} className="group/navitem">
              <div
                className={cn(
                  'flex items-center rounded-md text-sm transition-colors',
                  inAgentRoute
                    ? 'bg-black/5 text-sidebar-accent-foreground dark:bg-white/5'
                    : 'hover:bg-black/5 dark:hover:bg-white/5',
                )}
              >
                <button
                  type="button"
                  onClick={() => setAgentsOpen((open) => !open)}
                  aria-expanded={agentsOpen}
                  className={cn(
                    'flex shrink-0 items-center gap-1.5 py-2 pl-3 transition-colors',
                    inAgentRoute ? 'font-medium text-sidebar-accent-foreground' : 'text-sidebar-foreground',
                  )}
                >
                  <Bot size={18} className="shrink-0 block" />
                  <span className="whitespace-nowrap">{label}</span>
                  {/* 展开/收起指示箭头 */}
                  <ChevronDown
                    size={14}
                    className={cn(
                      'shrink-0 text-muted-foreground transition-transform duration-200',
                      !agentsOpen && '-rotate-90',
                    )}
                  />
                </button>

                {/* 折叠态头像带 — 只露图标，超出可拖拽/滚轮/箭头切换 */}
                {!agentsOpen && (
                  <AgentIconStrip
                    agents={agentList ?? []}
                    activeId={currentAgentId}
                    showRunning={hasRuntime}
                    className="ml-0.5 min-w-0 flex-1 pr-2"
                  />
                )}

                {/* hover 浮现「+」— 快速创建 Agent（折叠态让位给头像带，不展示） */}
                {agentsOpen && (
                  <button
                    type="button"
                    title={t('createAgent')}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCreateOpen(true);
                    }}
                    className="ml-auto mr-1 shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-black/10 hover:text-foreground group-hover/navitem:opacity-100 dark:hover:bg-white/10"
                  >
                    <Plus size={14} />
                  </button>
                )}
              </div>

              {agentsOpen && (
                <div className="mt-0.5 space-y-0.5">
                  {(agentList ?? []).map((agent) => {
                    // 可写：admin 管所有，私有 Agent 仅归属人
                    const canManage = isAdmin || !!agent.is_owner;
                    return (
                      <div key={agent.id} className="group/agent relative flex items-center">
                        <NavLink
                          to={`/agents/${agent.id}`}
                          className={cn(
                            'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors',
                            // hover 时给右侧操作按钮让位，避免盖住名字末尾 / 运行转圈
                            canManage && 'group-hover/agent:pe-14',
                            agent.id === currentAgentId
                              ? 'bg-black/5 dark:bg-white/5 text-sidebar-accent-foreground font-medium'
                              : 'text-muted-foreground hover:bg-black/5 dark:hover:bg-white/5 hover:text-sidebar-foreground',
                          )}
                        >
                          <AgentAvatar
                            icon={agent.avatar_icon}
                            color={agent.avatar_color}
                            name={agent.name}
                            className="size-6"
                          />
                          <span className="truncate">{agent.name}</span>
                          {/* 共享标识：已开放给其他成员 */}
                          {agent.is_shared === 1 && (
                            <Share2 size={10} className="shrink-0 text-muted-foreground" />
                          )}
                          {/* 有会话正在跑：与线程列表一致的转圈（需 runtime 上下文） */}
                          {hasRuntime && <AgentRunningMark agentId={agent.id} />}
                        </NavLink>
                        {canManage && (
                          <div className="absolute right-1 flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              title={t('editAgent')}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setEditingAgent(agent);
                              }}
                              className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-black/5 hover:text-foreground group-hover/agent:opacity-100 dark:hover:bg-white/5"
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              type="button"
                              title={t('deleteAgent')}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDeleteTarget(agent);
                              }}
                              className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-black/5 hover:text-destructive group-hover/agent:opacity-100 dark:hover:bg-white/5"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {(agentList ?? []).length === 0 && (
                    <p className="text-muted-foreground px-2 py-1.5 text-xs">
                      {t('agentsEmpty')}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Chat 会话区 — 仅在 Chat 路由下展示会话列表 */}
      {showChatSection && (
        <div className="flex-1 min-h-0 flex flex-col border-t border-sidebar-border">
          {/* 会话列表（含「新建对话」按钮，需 AssistantRuntimeProvider 上下文） */}
          <OverlayScrollbarsComponent
            element="div"
            options={THREAD_LIST_SCROLL_OPTIONS}
            defer
            className="flex-1 min-h-0"
          >
            <div className="p-2">
              <ThreadList showNew={false}/>
            </div>
          </OverlayScrollbarsComponent>
        </div>
      )}

      {/* Footer */}
      <div className="border-t border-sidebar-border">
        {/* User menu：点击用户区弹出设置菜单列表 */}
        <DropdownMenu open={userMenuOpen} onOpenChange={setUserMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex items-center w-full text-left cursor-pointer hover:bg-sidebar-accent',
                collapsed ? 'justify-center p-2' : 'gap-2 px-3 py-3',
              )}
            >
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-medium shrink-0">
                {user?.name?.[0]?.toUpperCase()}
              </div>
              {!collapsed && (
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{(user as any)?.username ?? user?.name}</p>
                  <p className="text-xs text-muted-foreground truncate">{user?.email}</p>
                </div>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align={collapsed ? 'center' : 'start'}
            sideOffset={8}
            className="min-w-52"
          >
            {/* 头部：头像 + 用户信息 + 退出 */}
            <div className="flex items-center gap-2 px-2 py-2">
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-medium shrink-0">
                {user?.name?.[0]?.toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{(user as any)?.username ?? user?.name}</p>
                <p className="text-xs text-muted-foreground truncate">{user?.email}</p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title={t('logout')}
                className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground shrink-0"
              >
                <LogOut size={16} />
              </button>
            </div>
            <DropdownMenuSeparator />
            {settingsItems.map((item) => (
              <DropdownMenuItem
                key={item.value}
                onClick={() => navigate(`/settings?section=${item.value}`)}
              >
                <item.icon />
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CreateAgentDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(created) => {
          navigate(`/agents/${created.id}`);
        }}
      />

      <AgentEditDialog
        agent={editingAgent}
        open={!!editingAgent}
        onOpenChange={(next) => {
          if (!next) setEditingAgent(null);
        }}
      />

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteAgent')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteAgentDesc', { name: deleteTarget?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              {t('common:cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
            >
              {deleteMutation.isPending ? t('common:deleting') : t('common:confirmDelete')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}

/** 侧边栏二级 Agent 列表项的最小字段 */
interface AgentMenuItem {
  id: string;
  name: string;
  avatar_icon?: string;
  avatar_color?: string;
  owner_id?: string | null;
  is_shared: number;
  is_owner?: boolean;
}
