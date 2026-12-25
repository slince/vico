import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import commonZhCN from './locales/zh-CN/common.json';
import assistantZhCN from './locales/zh-CN/assistant.json';
import sidebarZhCN from './locales/zh-CN/sidebar.json';
import authZhCN from './locales/zh-CN/auth.json';
import dashboardZhCN from './locales/zh-CN/dashboard.json';
import agentsZhCN from './locales/zh-CN/agents.json';
import skillsZhCN from './locales/zh-CN/skills.json';
import threadsZhCN from './locales/zh-CN/threads.json';
import knowledgeZhCN from './locales/zh-CN/knowledge.json';
import settingsZhCN from './locales/zh-CN/settings.json';
import appsZhCN from './locales/zh-CN/apps.json';
import scheduledTasksZhCN from './locales/zh-CN/scheduled-tasks.json';

import commonZhTW from './locales/zh-TW/common.json';
import assistantZhTW from './locales/zh-TW/assistant.json';
import sidebarZhTW from './locales/zh-TW/sidebar.json';
import authZhTW from './locales/zh-TW/auth.json';
import dashboardZhTW from './locales/zh-TW/dashboard.json';
import agentsZhTW from './locales/zh-TW/agents.json';
import skillsZhTW from './locales/zh-TW/skills.json';
import threadsZhTW from './locales/zh-TW/threads.json';
import knowledgeZhTW from './locales/zh-TW/knowledge.json';
import settingsZhTW from './locales/zh-TW/settings.json';
import appsZhTW from './locales/zh-TW/apps.json';
import scheduledTasksZhTW from './locales/zh-TW/scheduled-tasks.json';

import commonEn from './locales/en/common.json';
import assistantEn from './locales/en/assistant.json';
import sidebarEn from './locales/en/sidebar.json';
import authEn from './locales/en/auth.json';
import dashboardEn from './locales/en/dashboard.json';
import agentsEn from './locales/en/agents.json';
import skillsEn from './locales/en/skills.json';
import threadsEn from './locales/en/threads.json';
import knowledgeEn from './locales/en/knowledge.json';
import settingsEn from './locales/en/settings.json';
import appsEn from './locales/en/apps.json';
import scheduledTasksEn from './locales/en/scheduled-tasks.json';

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      'zh-CN': {
        common: commonZhCN,
        sidebar: sidebarZhCN,
        auth: authZhCN,
        dashboard: dashboardZhCN,
        agents: agentsZhCN,
        skills: skillsZhCN,
        threads: threadsZhCN,
        knowledge: knowledgeZhCN,
        settings: settingsZhCN,
        apps: appsZhCN,
        'scheduled-tasks': scheduledTasksZhCN,
        assistant: assistantZhCN,
      },
      'zh-TW': {
        common: commonZhTW,
        sidebar: sidebarZhTW,
        auth: authZhTW,
        dashboard: dashboardZhTW,
        agents: agentsZhTW,
        skills: skillsZhTW,
        threads: threadsZhTW,
        knowledge: knowledgeZhTW,
        settings: settingsZhTW,
        apps: appsZhTW,
        'scheduled-tasks': scheduledTasksZhTW,
        assistant: assistantZhTW,
      },
      en: {
        common: commonEn,
        sidebar: sidebarEn,
        auth: authEn,
        dashboard: dashboardEn,
        agents: agentsEn,
        skills: skillsEn,
        threads: threadsEn,
        knowledge: knowledgeEn,
        settings: settingsEn,
        apps: appsEn,
        'scheduled-tasks': scheduledTasksEn,
        assistant: assistantEn,
      },
    },
    fallbackLng: 'zh-CN',
    defaultNS: 'common',
    /**
     * 只支持这三种语言，带地区/文字的标签会被归一过去。
     *
     * browser-languagedetector 拿到的是完整 BCP-47（`en-US`、`zh-Hans-CN`），
     * 不声明 supportedLngs 时 i18n.language 会一直停在 `en-US`：
     * 设置页下拉框匹配不到选项显示空白，`LOCALE_MAP` 之类的映射表也查不到。
     *
     * 注意不要开 `nonExplicitSupportedLngs`：它会让 i18next 在查找文案时把
     * `zh-CN` / `zh-TW` 先裁成 language-only 的 `zh`，而我们的资源键就是
     * `zh-CN` / `zh-TW`，没有 `zh` 这一层，结果中文环境所有 key 都渲染成原文。
     */
    supportedLngs: ['zh-CN', 'zh-TW', 'en'],
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'i18n_lang',
      caches: ['localStorage'],
    },
    interpolation: {
      escapeValue: false,
    },
  });

/**
 * 当前生效的语言（已归一化到 `zh-CN` / `zh-TW` / `en`）。
 *
 * 统一走 `resolvedLanguage`：`i18n.language` 在部分情况下会保留地区标签（如 `en-US`），
 * 用它去查映射表或喂给 `Select` 会取不到值。
 */
export function getResolvedLanguage(): string {
  return i18n.resolvedLanguage || i18n.language || 'zh-CN';
}

/** 动态更新 HTML lang 属性和页面标题 */
i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
  document.title = i18n.t('appTitle', { ns: 'common' });
});

export default i18n;
