/**
 * 语音对话面板 —— 聊天页麦克风按钮点开后的全屏语音界面。
 *
 * 为什么做成独立面板而不是塞进 composer：
 *   语音模式是一个"持续占用麦克风"的状态，需要明确的进入/退出、状态反馈和打断提示；
 *   塞在输入框里会让"我正在被听"这件事变得不可见，也容易误触。
 *
 * 面板本身不处理音频，全部状态来自 `useVoiceMode`，
 * 这样语音逻辑与展示解耦：以后换 WebRTC 实时通道，这个组件不用改。
 */
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {useTranslation} from 'react-i18next';
import {AudioLines, MicOff} from 'lucide-react';

import {VoiceOrb, type VoiceOrbState} from '@/components/assistant-ui/elements/voice';
import {TooltipIconButton} from '@/components/assistant-ui/elements/tooltip-icon-button';
import {Button} from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {useVoiceMode, type VoiceModeStatus} from '@/hooks/use-voice-mode';
import {cn} from '@/lib/utils';

/** 从路由推断当前 Agent：/agents/:id（可带 /t/:threadId），其它路由用全局默认 */
function useRouteAgentId(): string | undefined {
  const location = useLocation();
  return useMemo(() => {
    const match = location.pathname.match(/^\/agents\/([^/]+)/);
    return match?.[1];
  }, [location.pathname]);
}

/** 语音状态 → 光球视觉状态 */
function orbStateFor(status: VoiceModeStatus, level: number): VoiceOrbState {
  if (status === 'speaking') return 'speaking';
  if (status === 'thinking') return 'connecting';
  if (status === 'listening' || status === 'idle') return level > 0.05 ? 'listening' : 'idle';
  return 'idle';
}

interface VoiceSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId?: string;
}

/**
 * 语音对话面板本体。
 *
 * 打开即申请麦克风；关闭即释放。
 */
export function VoiceSheet({open, onOpenChange, agentId}: VoiceSheetProps) {
  const {t} = useTranslation('assistant');
  const navigate = useNavigate();
  const voice = useVoiceMode({agentId, enabled: open});
  /** 每次打开面板只自动启动一次，避免配置刷新导致重复申请麦克风 */
  const autoStartedRef = useRef(false);

  // ASR / TTS 缺任何一个都进不了语音模式：不申请麦克风，先引导去配模型
  const needsSetup =
    voice.config != null && (!voice.config.asrAvailable || !voice.config.ttsAvailable);
  const protocolLimited = voice.config?.ttsProtocolLimited === true;

  useEffect(() => {
    if (!open) {
      autoStartedRef.current = false;
      return;
    }
    if (autoStartedRef.current) return;
    // 等配置回来再决定是"启动"还是"给引导"
    if (!voice.config) return;
    if (needsSetup || protocolLimited) return;
    autoStartedRef.current = true;
    void voice.start();
  }, [open, voice.config, needsSetup, protocolLimited, voice]);

  const goSettings = useCallback(() => {
    onOpenChange(false);
    navigate('/settings?section=models');
  }, [navigate, onOpenChange]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) voice.stop();
      onOpenChange(next);
    },
    [voice, onOpenChange],
  );

  const statusLabel = {
    idle: t('voice.statusIdle'),
    listening: t('voice.statusListening'),
    thinking: t('voice.statusThinking'),
    speaking: t('voice.statusSpeaking'),
    error: t('voice.statusError'),
  }[voice.status];

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="bottom" className="h-[70vh] rounded-t-2xl">
        <SheetHeader className="items-center text-center">
          <SheetTitle>{t('voice.title')}</SheetTitle>
          <SheetDescription>
            {voice.config?.tts
              ? t('voice.modelHint', {
                  asr: voice.config.asr?.model ?? '—',
                  tts: voice.config.tts.model,
                })
              : t('voice.modelFallbackHint')}
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6">
          <VoiceOrb
            state={orbStateFor(voice.status, voice.level)}
            volume={voice.level}
            variant="blue"
            className="size-44"
          />
          <p className="text-sm font-medium">{statusLabel}</p>

          {needsSetup ? (
            <div className="w-full max-w-sm space-y-2 rounded-lg border bg-muted/40 p-3 text-center">
              <p className="text-sm font-medium">{t('voice.setupTitle')}</p>
              <p className="text-xs text-muted-foreground">{t('voice.setupDesc')}</p>
              <Button size="sm" onClick={goSettings}>
                {t('voice.setupAction')}
              </Button>
            </div>
          ) : null}

          {protocolLimited && !needsSetup ? (
            <div className="w-full max-w-sm space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-center">
              <p className="text-xs text-amber-700 dark:text-amber-500">
                {t('voice.protocolLimited')}
              </p>
            </div>
          ) : null}

          {voice.error ? (
            <div className="w-full max-w-sm space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-center">
              <p className="text-xs text-destructive">{voice.error}</p>
              <Button size="sm" variant="outline" onClick={voice.clearError}>
                {t('voice.retry')}
              </Button>
            </div>
          ) : null}

          {/* 回显：让用户确认"我说的话被正确听到了" */}
          {voice.lastUserText ? (
            <p className="max-w-sm text-center text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{t('voice.youSaid')}</span>{' '}
              {voice.lastUserText}
            </p>
          ) : null}
          {voice.speakingText ? (
            <p className="max-w-sm text-center text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{t('voice.assistantSaid')}</span>{' '}
              {voice.speakingText}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-center gap-3 pb-6">
          {needsSetup || protocolLimited ? null : voice.active ? (
            <Button variant="secondary" onClick={() => voice.stop()}>
              <MicOff className="size-4" />
              {t('voice.mute')}
            </Button>
          ) : (
            <Button onClick={() => void voice.start()}>
              <AudioLines className="size-4" />
              {t('voice.start')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => handleOpenChange(false)}>
            {t('voice.close')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * composer 里的语音入口：一个麦克风按钮 + 面板。
 *
 * 只有当 Agent 开启了语音对话（`voice_config.enabled`）且 ASR/TTS 都能解析到模型时，
 * `/api/v1/voice/config` 才会返回 enabled=true，按钮才出现 —— 老 Agent 不会因为升级
 * 突然多出一个点了报错的按钮。
 */
export function VoiceModeAction() {
  const {t} = useTranslation('assistant');
  const agentId = useRouteAgentId();
  const [open, setOpen] = useState(false);

  return (
    <>
      <TooltipIconButton
        tooltip={t('voice.startConversation')}
        side="bottom"
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          'aui-composer-voice text-muted-foreground hover:text-foreground size-7 rounded-full',
          open && 'text-primary',
        )}
        aria-label={t('voice.startConversation')}
        onClick={() => setOpen(true)}
      >
        <AudioLines className="size-4" />
      </TooltipIconButton>
      <VoiceSheet open={open} onOpenChange={setOpen} agentId={agentId} />
    </>
  );
}
