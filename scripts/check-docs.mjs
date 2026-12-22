#!/usr/bin/env node
/**
 * docs:check —— 校验文档里引用的仓库路径是否还存在。
 *
 * 背景：入口文档（AGENTS.md / CLAUDE.md / docs/*.md）在包拆分、目录搬迁后极易失效，
 * 而它们正是人和 AI Agent 最先读的东西。本脚本只做一件事：把文档中反引号包裹的
 * 「看起来像仓库路径」的片段抽出来，逐个检查是否存在；缺失即报错退出。
 *
 * 设计取舍：
 * - 只校验含 `/` 的片段，纯文件名（`app.ts`）无法定位，跳过避免误报；
 * - 跳过 `@scope/pkg`、`~/...`、`http(s)://`、含 `*`/`{`/`…`/空格的片段（占位符与示例）；
 * - 以 `/` 结尾按目录校验，其余按文件校验；
 * - 允许相对 `vico/server`、`vico/web`、`packages`、`vico/skills`、`docs` 的简写。
 *
 * 用法：`pnpm docs:check`；有缺失时打印清单并以退出码 1 结束，便于挂到 CI。
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 需要校验的文档集合：入口文档 + docs 下的现行文档（历史目录 insights/feature/superpowers 排除） */
const DOCS = [
  'AGENTS.md',
  'CLAUDE.md',
  'PLAN.md',
  'docs/architecture.md',
  'docs/ts-server-best-practices.md',
  'docs/react-best-practices.md',
  'docs/ui-components.md',
  'docs/assistant-ui-components.md',
  'docs/light-apps.md',
  'vico/server/README.md'
];

/** 简写路径的补全前缀，按顺序尝试 */
const PREFIXES = [
  '',
  'vico/server/',
  'vico/server/src/',
  'vico/web/',
  'vico/web/src/',
  'vico/web/src/pages/',
  'vico/web/src/components/',
  'vico/web/src/components/assistant-ui/',
  'packages/',
  'vico/skills/',
  'apps/',
  'apps/snake-demo/',
  'docs/'
];

/** 文档里作为「目录/文件模板」出现的片段，不指向真实文件 */
const TEMPLATE_TOKENS = new Set(['references/', 'scripts/', 'assets/', 'server/index.ts', 'server/index.js']);

/** 同一行出现这些词时，说明引用是刻意保留的历史路径，跳过校验 */
const HISTORICAL_MARK = /已作废|已下线|已移除|历史|旧版|旧实现|deprecated/i;

const EXT = /\.(ts|tsx|js|mjs|json|yaml|yml|md|css|scss|txt|sh)$/;

/**
 * 判断一个反引号片段是否值得作为「仓库路径」校验。
 *
 * @param token - 反引号内的原文
 * @returns 是否需要校验
 */
function isCheckablePath(token) {
  if (!token.includes('/')) return false;
  if (/^(https?:|~|@|\/)/.test(token)) return false;
  if (/[*{}<>…\s]/.test(token)) return false;
  if (token.includes('://')) return false;
  if (token.startsWith('.')) return false;
  // 目录引用（以 / 结尾）或已知扩展名的文件
  return token.endsWith('/') || EXT.test(token);
}

/**
 * 在候选前缀下查找路径是否存在。
 *
 * @param token - 待校验路径
 * @returns 命中的绝对路径；未命中返回 undefined
 */
function resolveExisting(token) {
  const wantDir = token.endsWith('/');
  for (const prefix of PREFIXES) {
    const abs = join(ROOT, prefix + token);
    if (!existsSync(abs)) continue;
    const isDir = statSync(abs).isDirectory();
    if (wantDir === isDir) return abs;
    // 目录写成了文件形式（或反之）也算命中，避免因尾斜杠产生噪音
    return abs;
  }
  return undefined;
}

const missing = [];
let checked = 0;

for (const rel of DOCS) {
  const file = join(ROOT, rel);
  if (!existsSync(file)) {
    missing.push({ doc: rel, path: '(文档自身不存在)' });
    continue;
  }
  const text = readFileSync(file, 'utf8');
  const tokens = new Set([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim()));
  for (const token of tokens) {
    if (!isCheckablePath(token)) continue;
    if (TEMPLATE_TOKENS.has(token)) continue;
    // 该 token 所在的行若是「历史路径」说明，跳过
    const line = text.split('\n').find((l) => l.includes('`' + token + '`')) ?? '';
    if (HISTORICAL_MARK.test(line)) continue;
    checked++;
    if (!resolveExisting(token)) missing.push({ doc: rel, path: token });
  }
}

if (missing.length === 0) {
  console.log(`✅ docs:check 通过：${DOCS.length} 份文档，${checked} 处路径引用全部存在`);
  process.exit(0);
}

console.error(`❌ docs:check 失败：${missing.length} 处引用找不到`);
for (const m of missing) console.error(`  - ${m.doc} → ${m.path}`);
process.exit(1);
