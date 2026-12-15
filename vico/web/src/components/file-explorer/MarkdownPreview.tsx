'use client';

import {Children, isValidElement, type ReactNode} from 'react';
import ReactMarkdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';

import {SyntaxHighlighter} from '@/components/assistant-ui/elements/shiki-highlighter';

/**
 * Markdown 围栏语言的常见别名 → Shiki 语言名。
 * 未命中的语言一律按纯文本渲染，避免把未知标识直接丢给高亮器。
 */
const FENCE_LANGUAGES: Record<string, string> = {
  ts: 'typescript', typescript: 'typescript', tsx: 'tsx',
  js: 'javascript', javascript: 'javascript', jsx: 'jsx',
  py: 'python', python: 'python', rs: 'rust', rust: 'rust',
  sh: 'bash', bash: 'bash', shell: 'bash', zsh: 'bash',
  yml: 'yaml', yaml: 'yaml', md: 'markdown', markdown: 'markdown', mdx: 'mdx',
  'c++': 'cpp', cpp: 'cpp', cs: 'csharp', csharp: 'csharp',
  kt: 'kotlin', kotlin: 'kotlin', rb: 'ruby', ruby: 'ruby',
  go: 'go', java: 'java', json: 'json', jsonc: 'json', sql: 'sql',
  html: 'html', css: 'css', scss: 'scss', xml: 'xml',
  vue: 'vue', svelte: 'svelte', php: 'php', swift: 'swift', toml: 'toml',
};

/**
 * 把围栏语言标识规整为 Shiki 可识别的语言名。
 *
 * @param raw - 围栏后声明的语言（如 `ts`、`bash`）
 * @returns Shiki 语言名，无法识别时返回 `text`
 */
function normalizeFenceLanguage(raw: string | undefined): string {
  if (!raw) return 'text';
  return FENCE_LANGUAGES[raw.toLowerCase()] ?? 'text';
}

/**
 * 代码块渲染 — 承接 `pre > code` 结构，交给 Shiki 逐 token 上色。
 *
 * react-markdown 只对围栏代码块包 `pre`，所以这里用 `pre` 作为「这是块级代码」的判据，
 * 并从子元素上取 `language-*` 类名与源码文本。行内代码不经过这里，仍走 CSS 里的内联样式。
 */
function MarkdownCodeBlock({children}: {children: ReactNode}) {
  const child = Children.toArray(children)[0];
  if (!isValidElement<{className?: string; children?: ReactNode}>(child)) {
    return <pre>{children}</pre>;
  }

  const className = child.props.className ?? '';
  const language = normalizeFenceLanguage(/language-([^\s]+)/.exec(className)?.[1]);
  // 围栏内容的尾换行不属于源码，去掉以免渲染出多余空行
  const source = Children.toArray(child.props.children).join('').replace(/\n$/, '');

  return (
    <SyntaxHighlighter
      code={source}
      language={language}
      trim={false}
      // 文件预览里代码块上方没有语言/复制栏，把容器预设的「顶边直角、无上边框」还原成完整圆角
      className="[&_pre]:rounded-t-xl! [&_pre]:border-t!"
    />
  );
}

const markdownComponents: Components = {
  pre: ({children}) => <MarkdownCodeBlock>{children}</MarkdownCodeBlock>,
};

/**
 * Markdown 富文本预览（文件预览、面板等只读场景）。
 *
 * 与对话消息里的 Markdown 渲染保持一致的观感：结构由 `remark-gfm` 解析，
 * 代码块走 Shiki 语法高亮，其余元素的样式来自全局 `[data-aui="markdown"]` 规则。
 */
export function MarkdownPreview({content}: {content: string}) {
  return (
    <div data-aui="markdown" className="px-4 py-3">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
