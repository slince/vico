"use client";

// 1. React
import {type FC, useCallback, useMemo} from "react";

// 2. Third-party
import {useQuery} from "@tanstack/react-query";
import {
  type Unstable_SlashCommand,
  unstable_useComposerInput,
  unstable_useSlashCommandAdapter,
} from "@assistant-ui/react";
import {PuzzleIcon, ScissorsIcon} from "lucide-react";

// 3. API
import {ApiError, api} from "@/api/client";

// 5. Providers / Stores
import {useChat} from "@/providers/chat-provider";
import {useSystemNoticeStore} from "@/stores/system-notice-store";

// 4. UI
import {ComposerTriggerPopover} from "@/components/assistant-ui/elements/composer-trigger-popover.aui";

/** Skill 数据形状（来自 GET /api/v1/skills，仅取本组件所需字段） */
interface Skill {
  name: string;
  description: string;
  userInvocable: boolean;
}

/** 手动压缩接口的返回：成功为 CompactionResult，无可压缩区间时为 `{ compacted: false }` */
interface CompactResult {
  archivedTurnIds?: string[];
  removedTokens?: number;
  remainingTokens?: number;
  limitTokens?: number;
  compacted?: false;
}

/** 同一会话的「压缩中 → 压缩结果」用固定 id 关联，前端据此把两次事件合并成一条提示 */
const compactNoticeId = (threadId: string) => `context-compaction:${threadId}`;

/** 手动压缩失败文案：按状态码翻译，避免把后端英文 message 直接抛给用户 */
function compactErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return "已有压缩正在进行中，请稍候";
    if (error.status === 501) return "当前 Agent 未启用压缩配置";
    if (error.status === 400) return "未配置模型上下文窗口，无法压缩";
    if (error.status === 404) return "会话不存在或已被删除";
  }
  return "压缩请求失败，请稍后重试";
}

/** slash 命令图标映射：命令定义里的 icon 字符串 → 图标组件 */
const ICON_MAP: Record<string, FC<{ className?: string }>> = {
  compact: ScissorsIcon,
  skill: PuzzleIcon,
};

/** 内置 /compact 命令的 icon 键 */
const COMPACT_ICON = "compact";
/** skill 类命令的 icon 键 */
const SKILL_ICON = "skill";
/** 命令未命中 icon 映射时的默认图标 */
const FALLBACK_ICON = PuzzleIcon;

/**
 * 聊天输入框 slash command 数据 hook。
 *
 * 拉取 userInvocable 的 skill，与内置 /compact 一起构建命令集，
 * 返回 unstable_useSlashCommandAdapter 的结果（adapter/action/iconMap/fallbackIcon）。
 */
export function useComposerCommands() {
  const { setText } = unstable_useComposerInput();
  const { threadId } = useChat();
  const applyNotice = useSystemNoticeStore((state) => state.apply);
  const setManualCompacting = useSystemNoticeStore((state) => state.setManualCompacting);

  /**
   * 执行手动压缩：走 `POST /threads/:id/compact`（后端 → compactNow），
   * 用系统通知的 start → done/error 呈现过程与结果，期间锁住 composer。
   */
  const compactContext = useCallback(async () => {
    if (!threadId) return;

    const id = compactNoticeId(threadId);
    setManualCompacting(threadId, true);
    applyNotice(threadId, {
      id,
      kind: "context-compaction",
      level: "info",
      phase: "start",
      title: "正在压缩上下文…",
    });

    try {
      const result = await api<CompactResult>(`/threads/${threadId}/compact`, { method: "POST" });
      if (result.compacted === false) {
        applyNotice(threadId, {
          id,
          kind: "context-compaction",
          level: "info",
          phase: "done",
          title: "本次无需压缩",
          detail: "当前上下文仍在保留区间内",
        });
        return;
      }
      applyNotice(threadId, {
        id,
        kind: "context-compaction",
        level: "success",
        phase: "done",
        title: "上下文已压缩",
        metrics: {
          removedTokens: result.removedTokens ?? 0,
          remainingTokens: result.remainingTokens ?? 0,
          // 0 表示后端未配置 contextWindow，前端据此不渲染占比
          limitTokens: result.limitTokens ?? 0,
          archivedTurns: result.archivedTurnIds?.length ?? 0,
        },
      });
    } catch (error) {
      applyNotice(threadId, {
        id,
        kind: "context-compaction",
        level: "error",
        phase: "error",
        title: "上下文压缩失败",
        detail: compactErrorMessage(error),
      });
    } finally {
      setManualCompacting(threadId, false);
    }
  }, [threadId, applyNotice, setManualCompacting]);

  // 拉取 skill 列表（仅展示 userInvocable 的 skill）
  const { data: skills } = useQuery<Skill[]>({
    queryKey: ["skills"],
    queryFn: () => api("/skills"),
  });

  const commands = useMemo<Unstable_SlashCommand[]>(() => {
    const invocableSkills = (skills ?? []).filter((s) => s.userInvocable);

    return [
      {
        id: "compact",
        label: "压缩上下文",
        description: "总结并压缩当前对话上下文，释放上下文窗口",
        icon: COMPACT_ICON,
        // 直接调后端压缩，不再往输入框写提示词（旧实现只发一句自然语言，不会真正压缩）
        execute: () => {
          void compactContext();
        },
      },
      ...invocableSkills.map((skill) => ({
        id: skill.name,
        label: `/${skill.name}`,
        description: skill.description,
        icon: SKILL_ICON,
        execute: () =>
          setText(`请使用 skill「${skill.name}」帮我完成以下需求：`),
      })),
    ];
  }, [skills, setText, compactContext]);

  return unstable_useSlashCommandAdapter({
    commands,
    removeOnExecute: true,
    iconMap: ICON_MAP,
    fallbackIcon: FALLBACK_ICON,
  });
}

/**
 * 聊天输入框 slash command 弹层。
 *
 * 输入 `/` 弹出菜单，列出内置「压缩上下文」命令与所有 userInvocable 的 skill；
 * 选中后把对应指令文本写入输入框，用户补全需求后再发送。
 */
export function ComposerSlashCommands() {
  const slash = useComposerCommands();

  return (
    <ComposerTriggerPopover
      char="/"
      {...slash}
      className="w-[32rem] max-w-[calc(100vw-2rem)]"
      backLabel="返回"
      emptyItemsLabel="暂无可用命令"
      loadingLabel="加载中…"
    />
  );
}
