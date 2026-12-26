"use client";

// 1. React
import { useCallback, useEffect, useMemo, useState } from "react";

// 2. Third-party
import { useTranslation } from "react-i18next";
import { useAui, useAuiState, type LanguageModelConfig } from "@assistant-ui/react";
import {
  CheckIcon,
  ChevronDownIcon,
  LaptopIcon,
  MonitorIcon,
  RefreshCwIcon,
} from "lucide-react";

// 3. UI 组件
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";

// 4. Hooks / API
import { useChat } from "@/providers/chat-provider";
import { useThread } from "@/hooks/use-thread";
import { listExecEnvironments, type ExecEnvironment } from "@/api/exec";
import { useExecutionEnvSelection } from "@/stores/execution-env-selection";

/** 携带执行环境 id 的 modelContext config（随请求透传 body.config.executionEnvId） */
type ExecutionEnvConfig = LanguageModelConfig & { executionEnvId?: string | null };

/**
 * 执行环境选择器 — 决定这一轮的工具（bash / 文件）在哪台机器上执行。
 *
 * 两个固定项之外只列「此刻在线」的远端环境：离线机器选了也执行不了，不如不出现，
 * 免得多出一个必然报错的选项。本机（master）不是 daemon，不会出现在环境列表里，
 * 所以固定成第一项。
 *
 * 选中值通过 modelContext 随请求下发 `config.executionEnvId`，服务端按参数回写
 * `thread.metadata.executionEnvId`，工具执行层只认这份会话记录。
 */
export function ExecutionEnvSelectorAction() {
  const { t } = useTranslation("assistant");
  const { scope, threadId } = useChat();
  const api = useAui();
  const envId = useExecutionEnvSelection((s) => s.envId);
  const setEnvId = useExecutionEnvSelection((s) => s.setEnvId);
  const { data: thread } = useThread(threadId);
  const [open, setOpen] = useState(false);
  const [environments, setEnvironments] = useState<ExecEnvironment[]>([]);
  const [loading, setLoading] = useState(false);

  const inConversation = scope === "chat" || scope === "agent";

  // 把当前选择注册进 modelContext，与其它选择器的 config 浅合并
  useEffect(() => {
    return api.modelContext.register({
      getModelContext: () => {
        const config: ExecutionEnvConfig = { executionEnvId: envId };
        return { config };
      },
    });
  }, [api, envId]);

  // 打开已有会话时，选择器要反映该会话记录的执行环境，而不是沿用上一个会话的界面状态
  useEffect(() => {
    if (!threadId) return;
    const stored = thread?.metadata?.["executionEnvId"];
    setEnvId(typeof stored === "string" && stored.trim() ? stored.trim() : null);
  }, [threadId, thread, setEnvId]);

  // 新线程草稿写进 custom：会话列表分组/展示可以立刻反映「这轮跑在哪台机器」
  const newThreadId = useAuiState((s) => s.threads.newThreadId);
  useEffect(() => {
    if (!newThreadId) return;
    try {
      api.threads.item({ id: newThreadId }).updateCustom({ executionEnvId: envId });
    } catch (error) {
      console.warn("[execution-env] 写入新会话执行环境失败", error);
    }
  }, [api, envId, newThreadId]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setEnvironments(await listExecEnvironments());
    } catch (error) {
      console.warn("[execution-env] 拉取执行环境失败", error);
      setEnvironments([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // 打开面板时才拉列表：环境是「此刻在线」的快照，提前拉只会过期
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const current = useMemo(
    () => (envId ? environments.find((env) => env.envId === envId) : undefined),
    [envId, environments],
  );

  if (!inConversation) return null;

  // 选中的环境此刻不在线时也要显示出来（名称未知就退化为 id），否则用户会以为「没选」
  const triggerLabel = envId ? (current?.name ?? envId) : t("executionEnv.local");
  const remoteSelected = !!envId;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="execution-env-trigger"
          aria-label={t("executionEnv.trigger")}
          className={cn(
            "border-input hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 flex h-8 max-w-40 cursor-pointer items-center gap-1.5 rounded-md border bg-transparent px-2.5 py-1.5 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-1",
            remoteSelected && "border-primary/40 text-foreground",
          )}
        >
          {remoteSelected ? (
            <MonitorIcon className="size-3.5 shrink-0 opacity-60" />
          ) : (
            <LaptopIcon className="size-3.5 shrink-0 opacity-60" />
          )}
          <span className="min-w-0 flex-1 truncate font-medium">{triggerLabel}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-72 overflow-hidden rounded-xl p-0"
      >
        <Command>
          <CommandList>
            <CommandGroup heading={t("executionEnv.group")}>
              <CommandItem
                value="__local__"
                onSelect={() => {
                  setEnvId(null);
                  setOpen(false);
                }}
                className="gap-2.5 rounded-lg px-2.5 py-2"
              >
                <LaptopIcon className="size-3.5 shrink-0 opacity-60" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-medium">{t("executionEnv.local")}</span>
                  <span className="text-muted-foreground truncate text-[11px]">
                    {t("executionEnv.localDesc")}
                  </span>
                </div>
                {!remoteSelected && <CheckIcon className="size-4 shrink-0" />}
              </CommandItem>

              {environments.map((env) => {
                const selected = env.envId === envId;
                return (
                  <CommandItem
                    key={env.envId}
                    value={env.envId}
                    onSelect={() => {
                      setEnvId(env.envId);
                      setOpen(false);
                    }}
                    className="gap-2.5 rounded-lg px-2.5 py-2"
                  >
                    <MonitorIcon className="size-3.5 shrink-0 opacity-60" />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-xs font-medium">{env.name}</span>
                      <span className="text-muted-foreground truncate text-[11px]">
                        {env.platform} · {env.workspaceRoot}
                      </span>
                    </div>
                    {selected && <CheckIcon className="size-4 shrink-0" />}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>

        {remoteSelected && (
          <div className="border-border text-muted-foreground border-t px-2.5 py-2 text-[11px] leading-relaxed">
            {t("executionEnv.remotePathNote")}
          </div>
        )}

        <div className="border-border flex items-center justify-between gap-2 border-t px-2.5 py-2">
          <span className="text-muted-foreground truncate text-[11px]">
            {loading
              ? t("executionEnv.loading")
              : environments.length === 0
                ? t("executionEnv.empty")
                : t("executionEnv.hint")}
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            aria-label={t("executionEnv.refresh")}
            className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer rounded p-1 transition-colors"
          >
            <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
