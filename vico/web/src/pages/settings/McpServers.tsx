// 1. React
import {useCallback, useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';

// 2. Third-party
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';

// 3. API
import {api} from '@/api/client';

// 4. UI components
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Skeleton} from '@/components/ui/skeleton';
import {Switch} from '@/components/ui/switch';
import {Textarea} from '@/components/ui/textarea';
import {cn} from '@/lib/utils';

/** 连接状态 */
type McpState = 'idle' | 'connecting' | 'ready' | 'error';

/** 传输配置 */
type Transport =
  | {type: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string}
  | {type: 'http'; url: string; headers?: Record<string, string>};

/** 列表项（GET /api/v1/mcp/servers） */
interface McpServerEntry {
  id: string;
  name: string;
  enabled: boolean;
  transport: Transport;
  status: {state: McpState; toolCount: number; error?: string};
  tools: {name: string; description: string | null}[];
}

/** 试连结果（POST /api/v1/mcp/servers/test） */
interface ProbeResult {
  ok: boolean;
  tools: {name: string; description?: string}[];
  error?: string;
  durationMs: number;
}

/** 表单状态 */
interface FormState {
  name: string;
  enabled: boolean;
  type: 'stdio' | 'http';
  command: string;
  /** 每行一个参数，避免让用户在单行里自己转义 */
  args: string;
  env: string;
  url: string;
  headers: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  enabled: true,
  type: 'stdio',
  command: '',
  args: '',
  env: '',
  url: '',
  headers: '',
};

/** 状态灯配色与图标 */
const STATE_STYLE: Record<McpState, {badge: string; labelKey: string}> = {
  ready: {badge: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400', labelKey: 'mcp.state.ready'},
  error: {badge: 'bg-destructive/15 text-destructive', labelKey: 'mcp.state.error'},
  connecting: {badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400', labelKey: 'mcp.state.connecting'},
  idle: {badge: 'bg-muted text-muted-foreground', labelKey: 'mcp.state.idle'},
};

/** `KEY=VALUE` 行解析成对象；忽略空行与不含等号的行 */
function parseKeyValues(raw: string): Record<string, string> | undefined {
  const entries = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('='))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index).trim(), line.slice(index + 1).trim()] as const;
    })
    .filter(([key]) => key.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** 对象渲染成 `KEY=VALUE` 行 */
function stringifyKeyValues(value?: Record<string, string>): string {
  return value ? Object.entries(value).map(([k, v]) => `${k}=${v}`).join('\n') : '';
}

/** 传输摘要（列表里一行说明它是怎么连的） */
function transportSummary(transport: Transport): string {
  return transport.type === 'stdio'
    ? `stdio · ${transport.command} ${(transport.args ?? []).join(' ')}`.trim()
    : `http · ${transport.url}`;
}

/** server 记录 → 表单状态 */
function toForm(server: McpServerEntry): FormState {
  const base = {...EMPTY_FORM, name: server.name, enabled: server.enabled};
  return server.transport.type === 'stdio'
    ? {
        ...base,
        type: 'stdio',
        command: server.transport.command,
        args: (server.transport.args ?? []).join('\n'),
        env: stringifyKeyValues(server.transport.env),
      }
    : {
        ...base,
        type: 'http',
        url: server.transport.url,
        headers: stringifyKeyValues(server.transport.headers),
      };
}

/** 表单状态 → 请求体 */
function toTransport(form: FormState): Transport {
  if (form.type === 'http') {
    return {
      type: 'http',
      url: form.url.trim(),
      ...(parseKeyValues(form.headers) ? {headers: parseKeyValues(form.headers)} : {}),
    };
  }
  const args = form.args
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    type: 'stdio',
    command: form.command.trim(),
    ...(args.length > 0 ? {args} : {}),
    ...(parseKeyValues(form.env) ? {env: parseKeyValues(form.env)} : {}),
  };
}

/**
 * MCP 服务管理页。
 *
 * 配置存 DB、连接由服务端连接池持有：保存后服务端按 name 增量重连，
 * 因此这里只需要刷新列表即可看到新状态，不需要重启进程。
 */
export default function McpServers() {
  const {t} = useTranslation('settings');
  const queryClient = useQueryClient();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpServerEntry | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const {data: servers, isLoading} = useQuery<McpServerEntry[]>({
    queryKey: ['mcp-servers'],
    queryFn: () => api('/mcp/servers'),
    // 状态是服务端内存快照，轮询比手动刷新更贴近真实
    refetchInterval: 10_000,
  });

  const invalidate = useCallback(
    () => queryClient.invalidateQueries({queryKey: ['mcp-servers']}),
    [queryClient],
  );

  const createMutation = useMutation({
    mutationFn: (body: unknown) =>
      api('/mcp/servers', {method: 'POST', body: JSON.stringify(body)}),
    onSuccess: async () => {
      toast.success(t('mcp.saved'));
      setDialogOpen(false);
      await invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const updateMutation = useMutation({
    mutationFn: ({id, body}: {id: string; body: unknown}) =>
      api(`/mcp/servers/${id}`, {method: 'PATCH', body: JSON.stringify(body)}),
    onSuccess: async () => {
      toast.success(t('mcp.saved'));
      setDialogOpen(false);
      await invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api(`/mcp/servers/${id}`, {method: 'DELETE'}),
    onSuccess: async () => {
      toast.success(t('mcp.deleted'));
      await invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const testMutation = useMutation({
    mutationFn: (body: unknown) =>
      api<ProbeResult>('/mcp/servers/test', {method: 'POST', body: JSON.stringify(body)}),
    onSuccess: (result) => {
      setProbe(result);
      if (result.ok) toast.success(t('mcp.testOk', {count: result.tools.length}));
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const openCreate = useCallback(() => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setProbe(null);
    setDialogOpen(true);
  }, []);

  const openEdit = useCallback((server: McpServerEntry) => {
    setEditing(server);
    setForm(toForm(server));
    setProbe(null);
    setDialogOpen(true);
  }, []);

  const toggleEnabled = useCallback(
    (server: McpServerEntry, enabled: boolean) =>
      updateMutation.mutate({
        id: server.id,
        body: {name: server.name, enabled, transport: server.transport},
      }),
    [updateMutation],
  );

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const submit = useCallback(() => {
    const body = {name: form.name.trim(), enabled: form.enabled, transport: toTransport(form)};
    if (editing) updateMutation.mutate({id: editing.id, body});
    else createMutation.mutate(body);
  }, [form, editing, createMutation, updateMutation]);

  const pending = createMutation.isPending || updateMutation.isPending;
  const list = useMemo(() => servers ?? [], [servers]);

  // ====================== 加载态 ======================
  if (isLoading) {
    return (
      <div className="space-y-4">
        {[0, 1].map((i) => (
          <Card key={i}>
            <CardHeader>
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-4 w-64" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-10 w-full" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold">{t('mcp.title')}</h3>
          <p className="text-sm text-muted-foreground">{t('mcp.description')}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" size="sm" onClick={() => invalidate()}>
            <RefreshCw className="mr-1.5 size-4" />
            {t('mcp.refresh')}
          </Button>
          <Button size="sm" onClick={openCreate}>
            <Plus className="mr-1.5 size-4" />
            {t('mcp.add')}
          </Button>
        </div>
      </div>

      {list.length === 0 ? (
        <Empty>
          <EmptyMedia variant="icon">
            <Plug className="size-5" />
          </EmptyMedia>
          <EmptyTitle>{t('mcp.emptyTitle')}</EmptyTitle>
          <EmptyDescription>{t('mcp.emptyDescription')}</EmptyDescription>
        </Empty>
      ) : (
        <div className="space-y-3">
          {list.map((server) => {
            const style = STATE_STYLE[server.status.state];
            const isExpanded = expanded.has(server.id);
            return (
              <Card key={server.id}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-base">{server.name}</CardTitle>
                        <Badge variant="secondary" className={cn('gap-1', style.badge)}>
                          {server.status.state === 'connecting' ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : server.status.state === 'ready' ? (
                            <CheckCircle2 className="size-3" />
                          ) : (
                            <AlertCircle className="size-3" />
                          )}
                          {t(style.labelKey)}
                        </Badge>
                        {server.status.state === 'ready' && (
                          <span className="text-xs text-muted-foreground">
                            {t('mcp.toolCount', {count: server.status.toolCount})}
                          </span>
                        )}
                      </div>
                      <CardDescription className="truncate font-mono text-xs">
                        {transportSummary(server.transport)}
                      </CardDescription>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Switch
                        checked={server.enabled}
                        onCheckedChange={(checked) => toggleEnabled(server, checked)}
                        aria-label={t('mcp.enabled')}
                      />
                      <Button variant="ghost" size="sm" onClick={() => openEdit(server)}>
                        {t('mcp.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive"
                        onClick={() => deleteMutation.mutate(server.id)}
                        aria-label={t('common.delete', {ns: 'common'})}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2 pt-0">
                  {server.status.error && (
                    <p className="rounded-md bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">
                      {server.status.error}
                    </p>
                  )}
                  {server.tools.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => toggleExpanded(server.id)}
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                      >
                        <ChevronDown
                          className={cn('size-3.5 transition-transform', isExpanded && 'rotate-180')}
                        />
                        {t('mcp.viewTools', {count: server.tools.length})}
                      </button>
                      {isExpanded && (
                        <ul className="space-y-1 rounded-md border p-2">
                          {server.tools.map((tool) => (
                            <li key={tool.name} className="text-xs">
                              <span className="font-mono">{tool.name}</span>
                              {tool.description && (
                                <span className="ml-2 text-muted-foreground">
                                  {tool.description}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? t('mcp.editTitle') : t('mcp.addTitle')}</DialogTitle>
            <DialogDescription>{t('mcp.formDescription')}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="mcp-name">{t('mcp.name')}</Label>
              <Input
                id="mcp-name"
                value={form.name}
                onChange={(e) => setForm({...form, name: e.target.value})}
                placeholder="filesystem"
              />
              <p className="text-xs text-muted-foreground">{t('mcp.nameHint')}</p>
            </div>

            <div className="space-y-1.5">
              <Label>{t('mcp.transport')}</Label>
              <Select
                value={form.type}
                onValueChange={(value) => setForm({...form, type: value as 'stdio' | 'http'})}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="stdio">{t('mcp.transportStdio')}</SelectItem>
                  <SelectItem value="http">{t('mcp.transportHttp')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.type === 'stdio' ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-command">{t('mcp.command')}</Label>
                  <Input
                    id="mcp-command"
                    value={form.command}
                    onChange={(e) => setForm({...form, command: e.target.value})}
                    placeholder="npx"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-args">{t('mcp.args')}</Label>
                  <Textarea
                    id="mcp-args"
                    rows={3}
                    value={form.args}
                    onChange={(e) => setForm({...form, args: e.target.value})}
                    placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/docs'}
                    className="font-mono text-xs"
                  />
                  <p className="text-xs text-muted-foreground">{t('mcp.argsHint')}</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-env">{t('mcp.env')}</Label>
                  <Textarea
                    id="mcp-env"
                    rows={2}
                    value={form.env}
                    onChange={(e) => setForm({...form, env: e.target.value})}
                    placeholder="API_KEY=xxx"
                    className="font-mono text-xs"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-url">{t('mcp.url')}</Label>
                  <Input
                    id="mcp-url"
                    value={form.url}
                    onChange={(e) => setForm({...form, url: e.target.value})}
                    placeholder="https://example.com/mcp"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-headers">{t('mcp.headers')}</Label>
                  <Textarea
                    id="mcp-headers"
                    rows={2}
                    value={form.headers}
                    onChange={(e) => setForm({...form, headers: e.target.value})}
                    placeholder="Authorization=Bearer xxx"
                    className="font-mono text-xs"
                  />
                </div>
              </>
            )}

            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <div>
                <p className="text-sm font-medium">{t('mcp.enabled')}</p>
                <p className="text-xs text-muted-foreground">{t('mcp.enabledHint')}</p>
              </div>
              <Switch
                checked={form.enabled}
                onCheckedChange={(checked) => setForm({...form, enabled: checked})}
              />
            </div>

            {probe && (
              <div
                className={cn(
                  'rounded-md px-3 py-2 text-xs',
                  probe.ok ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-destructive/10 text-destructive',
                )}
              >
                <p className="font-medium">
                  {probe.ok
                    ? t('mcp.probeOk', {count: probe.tools.length, ms: probe.durationMs})
                    : t('mcp.probeFail')}
                </p>
                {probe.ok ? (
                  <p className="mt-1 font-mono">{probe.tools.map((tool) => tool.name).join(', ')}</p>
                ) : (
                  <p className="mt-1 font-mono">{probe.error}</p>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              variant="outline"
              onClick={() => {
                setProbe(null);
                testMutation.mutate({
                  name: form.name.trim() || 'probe',
                  enabled: form.enabled,
                  transport: toTransport(form),
                });
              }}
              disabled={testMutation.isPending}
            >
              {testMutation.isPending ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" />
              ) : (
                <PlugZap className="mr-1.5 size-4" />
              )}
              {t('mcp.test')}
            </Button>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setDialogOpen(false)}>
                {t('common.cancel', {ns: 'common'})}
              </Button>
              <Button onClick={submit} disabled={pending || form.name.trim().length === 0}>
                {pending && <Loader2 className="mr-1.5 size-4 animate-spin" />}
                {t('common.save', {ns: 'common'})}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
