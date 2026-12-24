// 1. React
import { useState, useCallback, useMemo } from 'react';

// 2. Third-party
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { MessagesSquare, Search, Trash2 } from 'lucide-react';

// 3. API
import { api } from '@/api/client';

// 4. UI components
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select';
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
import {
  Empty,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from '@/components/ui/empty';
import {
  AlertDialog, AlertDialogContent,
  AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter,
} from '@/components/ui/alert-dialog';
import { formatDateTime } from '@/lib/date-format';
import { formatTokens, totalTokens } from '@/lib/token-format';

// 5. Sub-components
import ThreadTableSkeleton from './threads/ThreadTableSkeleton';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Thread {
  id: string;
  title?: string;
  userId?: string;
  agentId: string;
  messageCount: number;
  updatedAt: number;
  metadata?: {
    usage?: {
      inputTokens?: { total?: number };
      outputTokens?: { total?: number };
    };
  };
}

interface Agent {
  id: string;
  name: string;
}

/**
 * 每页会话数。
 *
 * 请求时会多要一条（`limit = PAGE_SIZE + 1`）用来判断是否存在下一页，
 * 接口保持返回数组，不必为此引入 `{ items, total }` 的新结构去改动其它消费点。
 */
const PAGE_SIZE = 20;

/**
 * Threads list page.
 *
 * Displays a searchable, filterable table of all user-Agent threads.
 * Each row links through to a thread detail page (`/threads/:id`).
 *
 * States handled:
 * - loading – skeleton table rows
 * - empty   – Empty component with descriptive text
 * - error   – fallback message
 * - data    – fully populated table
 */
export default function Threads() {
  const { t } = useTranslation('threads');
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [page, setPage] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);

  const {
    data: rawThreads,
    isLoading: threadsLoading,
  } = useQuery<Thread[]>({
    // page 进 queryKey：翻页是一次独立请求，同时天然复用上一页的缓存
    queryKey: ['threads', search, agentFilter, page],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (agentFilter) params.set('agent_id', agentFilter);
      params.set('limit', String(PAGE_SIZE + 1));
      params.set('offset', String(page * PAGE_SIZE));
      return api(`/threads?${params.toString()}`);
    },
  });

  // 多取一条只用于判断还有没有下一页，不渲染
  const threads = rawThreads?.slice(0, PAGE_SIZE);
  const hasNextPage = (rawThreads?.length ?? 0) > PAGE_SIZE;

  const { data: agents } = useQuery<Agent[]>({
    queryKey: ['agents'],
    queryFn: () => api('/agents'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api(`/threads/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['threads'] });
      setDeleteTarget(null);
    },
  });

  const threadRows: Thread[] = threads ?? [];
  const agentsList: Agent[] = agents ?? [];

  // Agent 名称查表：列表只拿到 agentId，显示 8 位短 ID 对用户没意义
  const agentNames = useMemo(
    () => new Map(agentsList.map((agent) => [agent.id, agent.name])),
    [agentsList],
  );

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
      setPage(0); // 换搜索词必须回到第一页，否则会停在旧 offset 上出现空页
    },
    [],
  );

  const handleAgentFilterChange = useCallback((value: string) => {
    setAgentFilter(value === 'all' ? '' : value);
    setPage(0);
  }, []);

  if (threadsLoading) {
    return <ThreadTableSkeleton />;
  }

  if (!rawThreads) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        {t('loadError')}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h3 className="text-2xl font-bold tracking-tight">{t('pageTitle')}</h3>
        <p className="text-sm text-muted-foreground">
          {t('pageInfo', { page: page + 1 })}
        </p>
      </div>

      <div className="flex gap-3 items-center">
        <div className="relative flex-1 max-w-sm">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
          <Input
            type="text"
            value={search}
            onChange={handleSearchChange}
            placeholder={t('searchPlaceholder')}
            className="pl-9"
          />
        </div>

        <Select
          value={agentFilter || 'all'}
          onValueChange={handleAgentFilterChange}
        >
          <SelectTrigger className="w-44">
            <SelectValue placeholder={t('filterAll')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('filterAll')}</SelectItem>
            {agentsList.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agent.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {threadRows.length === 0 ? (
        <Empty className="py-16">
          <EmptyMedia variant="icon">
            <MessagesSquare />
          </EmptyMedia>
          <EmptyTitle>{t('emptyTitle')}</EmptyTitle>
          <EmptyDescription>
            {search || agentFilter
              ? t('noMatchDescription')
              : t('emptyDescription')}
          </EmptyDescription>
        </Empty>
      ) : (
        /* 不用外框和行分隔线，靠留白与 hover 建立分组 */
        <div className="overflow-x-auto rounded-xl bg-muted/25 p-1">
          {/* 窄屏横向滚动而不是压窄每列：ID 列展示完整值，不能被挤到换行 */}
          <Table className="min-w-[980px]">
            <TableHeader className="[&_tr]:border-b [&_tr]:border-border/40">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 w-[34%] min-w-[280px] pl-3 text-xs font-normal text-muted-foreground">
                  {t('columnThread')}
                </TableHead>
                <TableHead className="h-9 w-[220px] whitespace-nowrap text-xs font-normal text-muted-foreground">
                  {t('columnUser')}
                </TableHead>
                <TableHead className="h-9 w-[160px] whitespace-nowrap text-xs font-normal text-muted-foreground">
                  {t('columnAgent')}
                </TableHead>
                <TableHead className="h-9 w-20 whitespace-nowrap text-right text-xs font-normal text-muted-foreground">
                  {t('columnMessages')}
                </TableHead>
                <TableHead className="h-9 w-24 whitespace-nowrap text-right text-xs font-normal text-muted-foreground">
                  {t('columnTokens')}
                </TableHead>
                <TableHead className="h-9 w-[168px] whitespace-nowrap text-xs font-normal text-muted-foreground">
                  {t('columnTime')}
                </TableHead>
                <TableHead className="h-9 w-[104px] whitespace-nowrap pr-3 text-right text-xs font-normal text-muted-foreground">
                  {t('columnActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {threadRows.map((thread) => (
                <TableRow
                  key={thread.id}
                  className="group cursor-pointer border-b-0! transition-colors hover:bg-background"
                  onClick={() => navigate(`/chat/${thread.id}`)}
                >
                  {/* 主列：标题（长标题截断但 hover 可看全）+ 完整 session id */}
                  <TableCell className="py-3 pl-3">
                    <span
                      className="block truncate text-sm font-medium"
                      title={thread.title || t('untitledThread')}
                    >
                      {thread.title || (
                        <span className="text-muted-foreground">{t('untitledThread')}</span>
                      )}
                    </span>
                    <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/50" title={thread.id}>
                      {thread.id}
                    </p>
                  </TableCell>

                  {/* userId 完整展示：UUID 一行放得下，不再截断 */}
                  <TableCell className="py-3">
                    <span className="block truncate font-mono text-[10px] leading-4 text-muted-foreground" title={thread.userId}>
                      {thread.userId || '—'}
                    </span>
                  </TableCell>

                  <TableCell className="py-3 text-sm">
                    {agentNames.get(thread.agentId) ? (
                      <span
                        className="block truncate"
                        title={agentNames.get(thread.agentId)}
                      >
                        {agentNames.get(thread.agentId)}
                      </span>
                    ) : (
                      // 找不到 Agent 名称时展示完整 id，截断后无法辨认
                      <span
                        className="block truncate font-mono text-[10px] leading-4 text-muted-foreground"
                        title={thread.agentId}
                      >
                        {thread.agentId}
                      </span>
                    )}
                  </TableCell>

                  <TableCell className="py-3 text-right text-sm tabular-nums">
                    {thread.messageCount}
                  </TableCell>

                  <TableCell className="py-3 text-right font-mono text-sm tabular-nums text-muted-foreground">
                    {formatTokens(totalTokens(thread.metadata?.usage))}
                  </TableCell>

                  <TableCell className="py-3 text-xs text-muted-foreground">
                    {formatDateTime(thread.updatedAt)}
                  </TableCell>

                  <TableCell className="py-3 pr-3">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="sm" asChild>
                        <Link
                          to={`/chat/${thread.id}`}
                          className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {t('viewButton')}
                        </Link>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={(e) => { e.stopPropagation(); setDeleteTarget(thread); }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* 分页：只有一页时整块不渲染，避免空控制器占位 */}
      {(page > 0 || hasNextPage) && (
        <Pagination>
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                text={t('prevPage')}
                aria-disabled={page === 0}
                className={page === 0 ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                onClick={(e) => {
                  e.preventDefault();
                  if (page > 0) setPage((prev) => prev - 1);
                }}
              />
            </PaginationItem>
            <PaginationItem>
              <span className="px-2 text-sm text-muted-foreground">
                {t('pageInfo', { page: page + 1 })}
              </span>
            </PaginationItem>
            <PaginationItem>
              <PaginationNext
                text={t('nextPage')}
                aria-disabled={!hasNextPage}
                className={!hasNextPage ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                onClick={(e) => {
                  e.preventDefault();
                  if (hasNextPage) setPage((prev) => prev + 1);
                }}
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteConfirmDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              {t('deleteCancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
              disabled={deleteMutation.isPending}
            >
              {t('deleteConfirm')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
