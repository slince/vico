import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from 'react-router-dom';
import {Bot, Folder, MessageSquarePlus, MoreHorizontal, Pencil, Search, Trash2} from 'lucide-react';

import {api} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {formatRelative} from '@/lib/date-format';
import {cn} from '@/lib/utils';

interface ThreadItem {
  id: string;
  title?: string | null;
  updatedAt: number;
  messageCount: number;
  metadata?: {workspace?: string; [key: string]: unknown} | null;
}

interface AgentThreadsTabProps {
  agentId: string;
  /** 该 Agent 的默认工作区（个人主页），绑定到它的会话归入「Agent 会话」 */
  agentWorkspace?: string;
  /** 当前会话，用于高亮 */
  activeThreadId?: string;
  /** 主对话 id — 不参与删除 */
  mainThreadId?: string;
}

/** 一个工作区分组下的会话集合 */
interface ThreadGroup {
  key: string;
  label: string;
  threads: ThreadItem[];
}

/** 路径比较前归一化：合并重复斜杠、去掉末尾斜杠 */
function normalizePath(path: string): string {
  return path.replace(/\/+/g, '/').replace(/\/+$/, '');
}

/**
 * 会话归属的工作区路径。
 *
 * 未绑定、或绑定到本 Agent 个人主页的会话返回空串（归入「Agent 会话」）。
 */
function workspaceOf(thread: ThreadItem, agentWorkspace?: string): string {
  const raw = thread.metadata?.workspace;
  if (typeof raw !== 'string') return '';
  const path = raw.trim();
  if (!path) return '';
  if (agentWorkspace && normalizePath(path) === normalizePath(agentWorkspace)) return '';
  return path;
}

/**
 * Agent 侧边栏「会话记录」页签。
 *
 * 列出该 Agent 参与的全部会话，支持搜索、重命名、删除与新建；点击进入对应会话。
 * 纯展示型列表：按会话绑定的 workspace 分组，「Agent 会话」排第一
 * （未绑定或绑定到本 Agent 主页），其余工作区按首次出现顺序排列，组头只是分隔标签。
 */
export function AgentThreadsTab({
  agentId,
  agentWorkspace,
  activeThreadId,
  mainThreadId,
}: AgentThreadsTabProps) {
  const {t} = useTranslation('agents');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [renaming, setRenaming] = useState<{id: string; title: string} | null>(null);
  const [removing, setRemoving] = useState<ThreadItem | null>(null);

  const {data, isLoading} = useQuery<ThreadItem[]>({
    queryKey: ['agent', agentId, 'threads'],
    queryFn: () => api(`/threads?agent_id=${encodeURIComponent(agentId)}`),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({queryKey: ['agent', agentId, 'threads']});
    queryClient.invalidateQueries({queryKey: ['threads']});
  };

  const rename = useMutation({
    mutationFn: (payload: {id: string; title: string}) =>
      api(`/threads/${payload.id}`, {
        method: 'PATCH',
        body: JSON.stringify({title: payload.title}),
      }),
    onSuccess: () => {
      invalidate();
      setRenaming(null);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/threads/${id}`, {method: 'DELETE'}),
    onSuccess: () => {
      invalidate();
      setRemoving(null);
    },
  });

  const createThread = useMutation({
    mutationFn: () => api<ThreadItem>('/threads', {method: 'POST', body: JSON.stringify({agentId})}),
    onSuccess: (thread) => {
      invalidate();
      navigate(`/agents/${agentId}/t/${thread.id}`);
    },
  });

  const list = useMemo(() => {
    const items = data ?? [];
    const kw = keyword.trim().toLowerCase();
    return kw ? items.filter((item) => (item.title ?? '').toLowerCase().includes(kw)) : items;
  }, [data, keyword]);

  // 按 workspace 分组：Agent 会话恒排第一，其余按「首个会话出现顺序」（后端已按 updatedAt desc）
  const groups = useMemo<ThreadGroup[]>(() => {
    const buckets = new Map<string, ThreadItem[]>();
    for (const thread of list) {
      const key = workspaceOf(thread, agentWorkspace);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(thread);
      else buckets.set(key, [thread]);
    }

    const result: ThreadGroup[] = [{
      key: '',
      label: t('thread.agentSessions'),
      threads: buckets.get('') ?? [],
    }];
    for (const [key, threads] of buckets) {
      if (!key) continue;
      result.push({key, label: key.split(/[\\/]/).filter(Boolean).pop() ?? key, threads});
    }
    return result.filter((group) => group.threads.length > 0);
  }, [list, agentWorkspace, t]);

  const renderThread = (thread: ThreadItem) => {
    const isMain = thread.id === mainThreadId;
    // 绑定外部工作区（项目）的会话属于普通对话，跳 /chat/:threadId；其余留在 Agent 会话路由
    const target = workspaceOf(thread, agentWorkspace)
      ? `/chat/${thread.id}`
      : `/agents/${agentId}/t/${thread.id}`;
    return (
      <div
        key={thread.id}
        className={cn(
          'group/thread relative mb-1 rounded-lg border border-transparent px-2.5 py-2 transition-colors hover:bg-black/5 dark:hover:bg-white/5',
          thread.id === activeThreadId && 'border-border bg-black/5 dark:bg-white/5',
        )}
      >
        <button
          type="button"
          onClick={() => navigate(target)}
          className="block w-full text-left"
        >
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
              {thread.title || t('hover.untitled')}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {formatRelative(new Date(thread.updatedAt))}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {isMain ? t('thread.main') : t('panel.messagesCount', {n: thread.messageCount})}
          </p>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="absolute right-1 top-1.5 size-6 opacity-0 transition-opacity group-hover/thread:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-36">
            <DropdownMenuItem
              onSelect={() => setRenaming({id: thread.id, title: thread.title ?? ''})}
            >
              <Pencil className="size-3.5" />
              {t('panel.rename')}
            </DropdownMenuItem>
            {!isMain && (
              <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(thread)}>
                <Trash2 className="size-3.5" />
                {t('panel.delete')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-2 py-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('panel.threadsSearch')}
            className="h-8 pl-7 text-xs"
          />
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          title={t('panel.newThread')}
          disabled={createThread.isPending}
          onClick={() => createThread.mutate()}
        >
          <MessageSquarePlus className="size-4" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {groups.map((group) => (
          <div key={group.key || '__ungrouped__'} className="mb-1">
            {/* 工作区分组标签 — 纯展示，仅作分隔 */}
            <div
              title={group.key || group.label}
              className="flex items-center gap-1.5 px-1.5 pb-1 pt-2 text-[11px] text-muted-foreground"
            >
              {group.key ? (
                <Folder className="size-3.5 shrink-0" />
              ) : (
                <Bot className="size-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground/70">
                {group.threads.length}
              </span>
            </div>
            <div className="pl-1">{group.threads.map(renderThread)}</div>
          </div>
        ))}

        {!isLoading && groups.length === 0 && (
          <div className="px-2 py-10 text-center">
            <p className="text-xs font-medium">{t('panel.threadsEmpty')}</p>
            <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
              {t('panel.threadsEmptyDesc')}
            </p>
          </div>
        )}
      </div>

      {/* 重命名 */}
      <AlertDialog open={!!renaming} onOpenChange={(open) => !open && setRenaming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('panel.rename')}</AlertDialogTitle>
          </AlertDialogHeader>
          <Input
            autoFocus
            value={renaming?.title ?? ''}
            onChange={(e) => setRenaming((cur) => (cur ? {...cur, title: e.target.value} : cur))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && renaming) rename.mutate(renaming);
            }}
          />
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>
              {t('common:cancel')}
            </Button>
            <Button
              disabled={!renaming?.title.trim() || rename.isPending}
              onClick={() => renaming && rename.mutate({...renaming, title: renaming.title.trim()})}
            >
              {t('common:save')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 删除确认 */}
      <AlertDialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('panel.deleteThreadTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('panel.deleteThreadDesc', {title: removing?.title || t('hover.untitled')})}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              {t('common:cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => removing && remove.mutate(removing.id)}
            >
              {t('common:confirmDelete')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}