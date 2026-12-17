import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { RotateCcw, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { MODEL_TYPES, isVoiceModelType, type ModelType, type ProviderEntry } from './providers';
import { ProviderCombobox } from './ProviderCombobox';

/** AddModelDialog 组件属性 */
interface AddModelDialogProps {
  /** 是否为编辑模式（否则为新增模式） */
  isEdit: boolean;
  /** 当前模型类型 */
  modelType: ModelType;
  /** 模型类型变更回调（编辑模式下类型被锁定，不触发） */
  onModelTypeChange: (type: ModelType) => void;
  /** 当前类型下可选的厂商列表（已按类型过滤，generic 恒保留） */
  providers: ProviderEntry[];
  /** 当前选中的厂商 ID */
  provider: string;
  /** 厂商变更回调 */
  onProviderChange: (provider: string) => void;
  /** 用户输入的模型名称 */
  modelName: string;
  /** 模型名称变更回调 */
  onModelNameChange: (name: string) => void;
  /** 用户输入的 API Key */
  apiKey: string;
  /** API Key 变更回调 */
  onApiKeyChange: (key: string) => void;
  /** 用户输入的 Base URL */
  baseURL: string;
  /** Base URL 变更回调 */
  onBaseURLChange: (url: string) => void;
  /** 上下文窗口（token），空串表示未设置 */
  contextWindow: string;
  /** 上下文窗口变更回调 */
  onContextWindowChange: (value: string) => void;
  /** 最大输出 tokens，空串表示未设置 */
  maxOutputTokens: string;
  /** 最大输出 tokens 变更回调 */
  onMaxOutputTokensChange: (value: string) => void;
  /** 是否显示模型名称建议下拉 */
  showSuggestions: boolean;
  /** 建议下拉显示状态变更回调 */
  onShowSuggestionsChange: (show: boolean) => void;
  /** 当前厂商 + 类型下的模型名建议列表 */
  currentSuggestions: string[];
  /** 当前 baseURL 与厂商预设是否一致 */
  isBaseURLModified: boolean;
  /** 重置 baseURL 为预设值 */
  onResetBaseURL: () => void;
  /** 选择模型名称建议回调 */
  onModelSuggestionPick: (name: string) => void;
  /** 语音参数：音色 ID（TTS） */
  voiceId: string;
  /** 语音参数：音色 ID 变更回调 */
  onVoiceIdChange: (value: string) => void;
  /** 语音参数：采样率（TTS），空串表示用供应商默认 */
  sampleRate: string;
  /** 语音参数：采样率变更回调 */
  onSampleRateChange: (value: string) => void;
  /** 语音参数：语速（TTS），1 为原速 */
  speed: string;
  /** 语音参数：语速变更回调 */
  onSpeedChange: (value: string) => void;
  /** 语音参数：识别语言（ASR），如 zh-CN */
  locale: string;
  /** 语音参数：语言变更回调 */
  onLocaleChange: (value: string) => void;
  /** 是否设为默认模型 */
  isDefault: boolean;
  /** 默认模型状态变更回调 */
  onIsDefaultChange: (isDefault: boolean) => void;
  /** 提交表单回调 */
  onSubmit: () => void;
  /** 是否正在提交中 */
  isPending: boolean;
}

/**
 * 添加/编辑模型对话框
 *
 * 按模型类型组织表单：模型类型 → 提供商（来自 catalog 接口）→ 模型名称（含建议下拉）
 * → API Key → Base URL（按厂商自动填充，可改可重置）→ 高级选项（上下文窗口/最大输出 tokens）
 * → 设为默认。
 *
 * @param props - 对话框属性，包括表单状态、变更回调和提交处理
 */
export default function AddModelDialog(props: AddModelDialogProps) {
  const {
    isEdit,
    modelType,
    onModelTypeChange,
    providers,
    provider,
    onProviderChange,
    modelName,
    onModelNameChange,
    apiKey,
    onApiKeyChange,
    baseURL,
    onBaseURLChange,
    contextWindow,
    onContextWindowChange,
    maxOutputTokens,
    onMaxOutputTokensChange,
    showSuggestions,
    onShowSuggestionsChange,
    currentSuggestions,
    isBaseURLModified,
    onResetBaseURL,
    onModelSuggestionPick,
    voiceId,
    onVoiceIdChange,
    sampleRate,
    onSampleRateChange,
    speed,
    onSpeedChange,
    locale,
    onLocaleChange,
    isDefault,
    onIsDefaultChange,
    onSubmit,
    isPending,
  } = props;

  const { t } = useTranslation('settings');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{isEdit ? t('llm.editDialogTitle') : t('llm.addDialogTitle')}</DialogTitle>
        <DialogDescription>
          {isEdit ? t('llm.editDialogDesc') : t('llm.addDialogDesc')}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        {/* 模型类型 + 提供商 */}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="model-type">{t('llm.typeLabel')}</Label>
            <Select value={modelType} onValueChange={(v) => onModelTypeChange(v as ModelType)} disabled={isEdit}>
              <SelectTrigger id="model-type" className="w-full">
                <SelectValue placeholder={t('llm.typePlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                {MODEL_TYPES.map((mt) => (
                  <SelectItem key={mt.value} value={mt.value}>
                    {t(mt.i18nKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>{t('llm.providerLabel')}</Label>
            <ProviderCombobox
              providers={providers}
              value={provider}
              onChange={onProviderChange}
              placeholder={t('llm.providerPlaceholder')}
            />
          </div>
        </div>

        {/* 模型名称输入（含建议下拉） */}
        <div className="space-y-2 relative">
          <Label htmlFor="model-name">{t('llm.modelNameLabel')}</Label>
          <Input
            id="model-name"
            value={modelName}
            onChange={(e) => {
              onModelNameChange(e.target.value);
              onShowSuggestionsChange(true);
            }}
            onFocus={() => onShowSuggestionsChange(true)}
            onBlur={() => setTimeout(() => onShowSuggestionsChange(false), 200)}
            placeholder={t('llm.modelNamePlaceholder', { name: currentSuggestions[0] || 'model-name' })}
          />
          {/* 模型名称建议下拉列表 */}
          {showSuggestions && currentSuggestions.length > 0 && (
            <div className="absolute z-10 top-full mt-0.5 w-full bg-popover border rounded-md shadow-lg py-1 max-h-56 overflow-y-auto">
              {currentSuggestions.map((m) => (
                <button
                  key={m}
                  type="button"
                  onMouseDown={() => onModelSuggestionPick(m)}
                  className="w-full text-left px-3 py-1.5 text-sm hover:bg-accent transition-colors"
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* API Key 输入 */}
        <div className="space-y-2">
          <Label htmlFor="model-apikey">{t('llm.apiKeyLabel')}</Label>
          <Input
            id="model-apikey"
            type="password"
            value={apiKey}
            onChange={(e) => onApiKeyChange(e.target.value)}
            placeholder={isEdit ? t('llm.apiKeyKeepHint') : t('llm.apiKeyPlaceholder')}
          />
        </div>

        {/* Base URL 输入 */}
        <div className="space-y-2">
          <Label htmlFor="model-baseurl">{t('llm.baseUrlLabel')}</Label>
          <div className="flex gap-1.5">
            <Input
              id="model-baseurl"
              value={baseURL}
              onChange={(e) => onBaseURLChange(e.target.value)}
              placeholder="https://api.example.com/v1"
              className="flex-1"
            />
            {/* 仅在 Base URL 被修改后显示重置按钮 */}
            {isBaseURLModified && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={onResetBaseURL}
                title={t('llm.baseUrlReset')}
              >
                <RotateCcw className="size-4" />
              </Button>
            )}
          </div>
        </div>

        {/* 语音参数：ASR 语言；TTS 音色 / 采样率 / 语速（存入 model_configs.params） */}
        {isVoiceModelType(modelType) && (
          <div className="space-y-4 rounded-lg border p-3">
            <p className="text-sm font-medium">{t('llm.voiceParamsTitle')}</p>
            <p className="text-xs text-muted-foreground">{t('llm.voiceParamsHint')}</p>

            {modelType === 'asr' && (
              <div className="space-y-2">
                <Label htmlFor="model-locale">{t('llm.localeLabel')}</Label>
                <Input
                  id="model-locale"
                  value={locale}
                  onChange={(e) => onLocaleChange(e.target.value)}
                  placeholder="zh-CN"
                />
              </div>
            )}

            {modelType === 'tts' && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="model-voice-id">{t('llm.voiceIdLabel')}</Label>
                  <Input
                    id="model-voice-id"
                    value={voiceId}
                    onChange={(e) => onVoiceIdChange(e.target.value)}
                    placeholder={t('llm.voiceIdPlaceholder')}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="model-sample-rate">{t('llm.sampleRateLabel')}</Label>
                    <Input
                      id="model-sample-rate"
                      type="number"
                      min={8000}
                      value={sampleRate}
                      onChange={(e) => onSampleRateChange(e.target.value)}
                      placeholder="24000"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="model-speed">{t('llm.speedLabel')}</Label>
                    <Input
                      id="model-speed"
                      type="number"
                      min={0.5}
                      max={2}
                      step={0.1}
                      value={speed}
                      onChange={(e) => onSpeedChange(e.target.value)}
                      placeholder="1.0"
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* 高级选项：仅对话/视觉模型，含上下文窗口与最大输出 tokens */}
        {(modelType === 'chat' || modelType === 'vllm') && (
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="h-8 px-2 -ml-2 text-sm text-muted-foreground hover:text-foreground"
              >
                {t('llm.advancedOptions')}
                <ChevronDown className={cn('size-4 transition-transform', advancedOpen && 'rotate-180')} />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3 pt-1">
              <div className="space-y-2">
                <Label htmlFor="model-context-window">{t('llm.contextWindowLabel')}</Label>
                <Input
                  id="model-context-window"
                  type="number"
                  min={1}
                  value={contextWindow}
                  onChange={(e) => onContextWindowChange(e.target.value)}
                  placeholder={t('llm.contextWindowPlaceholder')}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="model-max-output-tokens">{t('llm.maxOutputTokensLabel')}</Label>
                <Input
                  id="model-max-output-tokens"
                  type="number"
                  min={1}
                  value={maxOutputTokens}
                  onChange={(e) => onMaxOutputTokensChange(e.target.value)}
                  placeholder={t('llm.maxOutputTokensPlaceholder')}
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}

        {/* 设为默认 */}
        <div className="flex items-center gap-2">
          <Checkbox
            id="model-is-default"
            checked={isDefault}
            onCheckedChange={(checked) => onIsDefaultChange(checked === true)}
          />
          <Label htmlFor="model-is-default" className="cursor-pointer text-sm font-normal">
            {t('llm.isDefaultLabel')}
          </Label>
        </div>
      </div>
      <DialogFooter showCloseButton>
        <Button
          onClick={onSubmit}
          disabled={!modelName.trim() || (!isEdit && !apiKey.trim()) || isPending}
        >
          {isPending ? (isEdit ? t('llm.saving') : t('llm.adding')) : (isEdit ? t('llm.save') : t('llm.add'))}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
