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
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);

  const {
    data: threads,
    isLoading: threadsLoading,
  } = useQuery<Thread[]>({
    queryKey: ['threads', search, agentFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (agentFilter) params.set('agent_id', agentFilter);
      return api(`/threads?${params.toString()}`);
    },
  });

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
    },
    [],
  );

  const handleAgentFilterChange = useCallback((value: string) => {
    setAgentFilter(value === 'all' ? '' : value);
  }, []);

  if (threadsLoading) {
    return <ThreadTableSkeleton />;
  }

  if (!threads) {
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
          {t('totalRecords', { count: threadRows.length })}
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
        <div className="overflow-hidden rounded-xl bg-muted/25 p-1">
          <Table>
            <TableHeader className="[&_tr]:border-b [&_tr]:border-border/40">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 min-w-[200px] pl-3 text-xs font-normal text-muted-foreground">
                  {t('columnUser')}
                </TableHead>
                <TableHead className="h-9 text-xs font-normal text-muted-foreground">
                  {t('columnAgent')}
                </TableHead>
                <TableHead className="h-9 text-right text-xs font-normal text-muted-foreground">
                  {t('columnMessages')}
                </TableHead>
                <TableHead className="h-9 text-right text-xs font-normal text-muted-foreground">
                  {t('columnTokens')}
                </TableHead>
                <TableHead className="h-9 text-xs font-normal text-muted-foreground">
                  {t('columnTime')}
                </TableHead>
                <TableHead className="h-9 pr-3 text-right text-xs font-normal text-muted-foreground">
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
                  <TableCell className="py-3 pl-3">
                    <span className="font-mono text-xs text-foreground/80">
                      {thread.userId ? thread.userId.slice(0, 8) : '—'}
                    </span>
                    <p className="mt-0.5 font-mono text-[11px] text-muted-foreground/50">
                      {thread.id.slice(0, 8)}
                    </p>
                  </TableCell>

                  <TableCell className="py-3 text-sm">
                    {agentNames.get(thread.agentId) ? (
                      <span className="inline-block max-w-48 truncate align-bottom">
                        {agentNames.get(thread.agentId)}
                      </span>
                    ) : (
                      <span className="font-mono text-xs text-muted-foreground">
                        {thread.agentId.slice(0, 8)}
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
