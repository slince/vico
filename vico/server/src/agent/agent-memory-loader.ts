/**
 * Agent 个人记忆加载 — 读取 `~/vico/agents/{agent-id}/memory` 下的记忆文件。
 *
 * 目录结构约定：
 *
 *   ~/vico/agents/{agent-id}/memory/
 *   ├── MEMORY.md        # 主记忆文件，前 N 行注入提示词，超出部分由模型自行读取
 *   └── ...              # 其它记忆/笔记文件，仅列出文件名，由模型按需读取
 *
 * 注入策略：主文件只取前 {@link MAX_INJECT_LINES} 行，避免长期积累的记忆挤占上下文；
 * 超出部分在提示词里给出绝对路径，让模型需要时用 `read` 工具自行查看。
 *
 * 用「目录下各文件的 name + mtime + size」做签名缓存：内容未变化时直接复用上次解析结果，
 * 避免每轮都全量读取记忆文件。
 *
 * 文件访问统一走 `@vico/fs` 的 Filesystem 端口，默认本地实现；将来接入远程电脑时，
 * 换成对应的适配器即可，本模块与上层处理器无需改动。
 */
import { resolve } from 'node:path';
import { localFilesystem, type Filesystem } from '@vico/fs';
import { expandHome } from '../lib/path.js';

/** Agent id 允许的字符集（用于路径拼接前的校验，防目录穿越） */
const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 个人主页默认根目录（`~` 形式，与 AgentPersonalProcessor / agent-skill-loader 的约定一致） */
const DEFAULT_HOME_ROOT = '~/vico/agents';

/** 主记忆文件名 */
const MEMORY_FILE = 'MEMORY.md';

/** 注入提示词的最大行数 */
export const MAX_INJECT_LINES = 200;

/** 单文件读取体积上限（2 MiB）；超过时只提示大小，不读入内存 */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** 一次记忆加载的结果 */
export interface AgentMemorySnapshot {
  /** 记忆目录（`~` 形式，供提示词展示） */
  dir: string;
  /** 记忆目录绝对路径 */
  absoluteDir: string;
  /** 主记忆文件绝对路径 */
  absoluteFile: string;
  /** 是否存在主记忆文件 */
  hasMemoryFile: boolean;
  /** 注入用的前 N 行内容（无主文件或跳过读取时为空串） */
  excerpt: string;
  /** 主文件总行数 */
  totalLines: number;
  /** 是否因超出行数上限而被截断 */
  truncated: boolean;
  /** 主文件字节数 */
  bytes: number;
  /** 未注入内容的原因：文件过大或不可读 */
  skipped?: 'too-large' | 'unreadable';
  /** 目录下的其它文件（不含主文件） */
  others: string[];
}

/** 单个 Agent 的记忆缓存条目 */
interface CacheEntry {
  /** 目录签名（各文件的 name/mtime/size 汇总） */
  signature: string;
  /** 上次解析结果；无记忆时对应 null（返回空串签名区分，故此处不会存 null） */
  snapshot: AgentMemorySnapshot;
}

/** 记忆目录（绝对路径）→ 缓存条目 */
const cache = new Map<string, CacheEntry>();

/** 加载入口的可选参数 */
export interface AgentMemoryLoadOptions {
  /** 文件系统实现，默认本地文件系统（远程电脑场景注入对应适配器） */
  fs?: Filesystem;
  /** 个人主页根目录，默认 `~/vico/agents`（测试可注入临时目录） */
  homeRoot?: string;
}

/**
 * Agent 个人记忆目录（`~` 形式）。
 *
 * @param agentId - Agent id
 * @param homeRoot - 个人主页根目录，默认 `~/vico/agents`
 * @returns 形如 `~/vico/agents/{agent-id}/memory` 的路径
 */
export function agentMemoryDir(agentId: string, homeRoot: string = DEFAULT_HOME_ROOT): string {
  return `${homeRoot.replace(/\/+$/, '')}/${agentId}/memory`;
}

/**
 * 计算记忆目录签名：目录下每个文件的 name + mtime + size。
 *
 * 目录不存在、不可读或没有任何文件时返回空串（视作「无记忆」）。
 *
 * @param dir - 记忆目录绝对路径
 * @param fs - 文件系统实现
 * @returns 稳定的签名串，无内容时为空串
 */
async function computeSignature(dir: string, fs: Filesystem): Promise<string> {
  let entries: Awaited<ReturnType<Filesystem['readDir']>>;
  try {
    entries = await fs.readDir(dir);
  } catch {
    return '';
  }

  const parts: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile) continue;
    try {
      const stat = await fs.stat(resolve(dir, entry.name));
      if (stat.isFile) parts.push(`${entry.name}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      /* 单个条目不可读时跳过，不影响其它文件 */
    }
  }

  if (parts.length === 0) return '';
  parts.sort();
  return parts.join('|');
}

/**
 * 按行切分并截断前 {@link MAX_INJECT_LINES} 行。
 *
 * @param content - 文件全文
 * @returns 注入片段与总行数
 */
function excerptHead(content: string): { excerpt: string; totalLines: number } {
  // 末尾换行不产生额外内容行
  const normalized = content.endsWith('\n') ? content.slice(0, -1) : content;
  if (normalized.length === 0) return { excerpt: '', totalLines: 0 };

  const lines = normalized.split('\n');
  return {
    excerpt: lines.slice(0, MAX_INJECT_LINES).join('\n'),
    totalLines: lines.length,
  };
}

/**
 * 加载 Agent 的个人记忆。
 *
 * - agentId 非法（含路径分隔符等）时返回 null；
 * - 目录不存在或为空时返回 null，并清理该 agent 的缓存；
 * - 目录签名未变化时直接返回缓存结果；
 * - 主文件缺失或不可读时仍返回快照（只有目录说明与其它文件列表）。
 *
 * @param agentId - Agent id
 * @param options - 文件系统实现与主页根目录（默认本地文件系统 + `~/vico/agents`）
 * @returns 记忆快照，无记忆时为 null
 */
export async function loadAgentMemory(
  agentId: string,
  options: AgentMemoryLoadOptions = {},
): Promise<AgentMemorySnapshot | null> {
  if (!AGENT_ID_PATTERN.test(agentId)) return null;

  const fs = options.fs ?? localFilesystem;
  const tildeDir = agentMemoryDir(agentId, options.homeRoot);
  const absoluteDir = expandHome(tildeDir);

  const signature = await computeSignature(absoluteDir, fs);
  // 目录不存在或没有任何文件：清缓存，保证后续新增文件能重新解析
  if (!signature) {
    cache.delete(absoluteDir);
    return null;
  }

  const cached = cache.get(absoluteDir);
  if (cached && cached.signature === signature) return cached.snapshot;

  const snapshot = await buildSnapshot({
    fs,
    tildeDir,
    absoluteDir,
    tildeFile: `${tildeDir}/${MEMORY_FILE}`,
    absoluteFile: resolve(absoluteDir, MEMORY_FILE),
  });

  cache.set(absoluteDir, { signature, snapshot });
  return snapshot;
}

/**
 * 读取目录内容并组装快照。
 *
 * @param params - 目录与文件路径（`~` 形式与绝对路径各一份）
 * @returns 记忆快照
 */
async function buildSnapshot(params: {
  fs: Filesystem;
  tildeDir: string;
  absoluteDir: string;
  tildeFile: string;
  absoluteFile: string;
}): Promise<AgentMemorySnapshot> {
  const { fs, tildeDir, absoluteDir, absoluteFile } = params;

  const snapshot: AgentMemorySnapshot = {
    dir: tildeDir,
    absoluteDir,
    absoluteFile,
    hasMemoryFile: false,
    excerpt: '',
    totalLines: 0,
    truncated: false,
    bytes: 0,
    others: [],
  };

  // 其它文件：只列文件名，不读内容
  try {
    const entries = await fs.readDir(absoluteDir);
    snapshot.others = entries
      .filter((entry) => entry.isFile && entry.name !== MEMORY_FILE)
      .map((entry) => entry.name)
      .sort();
  } catch {
    /* 目录不可读时保持空列表 */
  }

  // 主记忆文件：存在才读，按行截断
  try {
    if (!(await fs.exists(absoluteFile))) return snapshot;

    const stat = await fs.stat(absoluteFile);
    if (!stat.isFile) return snapshot;

    snapshot.hasMemoryFile = true;
    snapshot.bytes = stat.size;

    if (stat.size > MAX_FILE_BYTES) {
      snapshot.skipped = 'too-large';
      return snapshot;
    }

    const { excerpt, totalLines } = excerptHead(await fs.readTextFile(absoluteFile));
    snapshot.excerpt = excerpt;
    snapshot.totalLines = totalLines;
    snapshot.truncated = totalLines > MAX_INJECT_LINES;
  } catch {
    snapshot.skipped = 'unreadable';
  }

  return snapshot;
}

/**
 * 清理个人记忆缓存。
 *
 * @param agentId - 指定 Agent；省略时清空全部（如测试或主页根目录切换场景）
 */
export function clearAgentMemoryCache(agentId?: string): void {
  if (agentId === undefined) {
    cache.clear();
    return;
  }
  const suffix = `/${agentId}/memory`;
  for (const key of cache.keys()) {
    if (key.endsWith(suffix)) cache.delete(key);
  }
}