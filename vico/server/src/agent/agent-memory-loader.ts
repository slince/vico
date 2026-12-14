/**
 * Agent 个人记忆加载 — 读取 `~/vico/agents/{agent-id}/memory` 下的记忆文件。
 *
 * 目录结构约定见 `agent-home.ts`：
 *
 *   ~/vico/agents/{agent-id}/memory/
 *   ├── MEMORY.md        # 主记忆文件，前 N 行注入提示词，超出部分由模型自行读取
 *   └── ...              # 其它记忆/笔记文件，仅列出文件名，由模型按需读取
 *
 * 注入策略：主文件只取前 {@link MAX_INJECT_LINES} 行，避免长期积累的记忆挤占上下文；
 * 超出部分在提示词里给出绝对路径，让模型需要时用 `read` 工具自行查看。
 *
 * 缓存只加在主文件上：`MEMORY.md` 需要解析与截断，用文件级缓存记住「截断后的行 + 总行数」；
 * 其它文件只列名字，一次 readDir 就够，不需要 stat。因此新增一个笔记文件不会让主文件缓存失效。
 *
 * 文件访问统一走 `@vico/fs` 的 Filesystem 端口，默认本地实现；接入远程电脑时换适配器即可。
 */
import { posix } from 'node:path';
import { localFilesystem, type Filesystem } from '@vico/fs';
import { FileSetCache } from '../lib/file-set-cache.js';
import { expandHome } from '../lib/path.js';
import { agentSubDir, isValidAgentId } from './agent-home.js';

/** 主记忆文件名 */
const MEMORY_FILE = 'MEMORY.md';

/** 注入提示词的最大行数 */
export const MAX_INJECT_LINES = 200;

/** 单文件读取体积上限（2 MiB）；超过时只提示大小，不读入内存 */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** 主记忆文件的解析结果 */
export interface AgentMemoryMain {
  /** 注入用的前 N 行内容（跳过读取时为空串） */
  excerpt: string;
  /** 主文件总行数 */
  totalLines: number;
  /** 是否因超出行数上限而被截断 */
  truncated: boolean;
  /** 主文件字节数 */
  bytes: number;
  /** 未注入内容的原因：文件过大或不可读 */
  skipped?: 'too-large' | 'unreadable';
}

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

/** 加载入口的可选参数 */
export interface AgentMemoryLoadOptions {
  /** 文件系统实现，默认本地文件系统（远程电脑场景注入对应适配器） */
  fs?: Filesystem;
  /** 个人主页根目录，默认 `~/vico/agents`（测试可注入临时目录） */
  homeRoot?: string;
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
 * 读取并解析主记忆文件。
 *
 * 体积超限时不读入内存，只带回字节数；读取失败时带回 `unreadable` 标记。
 * 两种情况都返回对象而非 null — 内容不可用属于「稳定的解析结果」，可以缓存，
 * 避免每轮重复尝试读取同一个坏文件。
 *
 * @param path - 主记忆文件绝对路径
 * @param stat - 已取得的文件元数据
 * @param fs - 文件系统实现
 * @returns 主文件解析结果；不是普通文件时为 null
 */
async function loadMemoryMain(
  path: string,
  stat: Awaited<ReturnType<Filesystem['stat']>>,
  fs: Filesystem,
): Promise<AgentMemoryMain | null> {
  if (!stat.isFile) return null;

  const base = { excerpt: '', totalLines: 0, truncated: false, bytes: stat.size };
  if (stat.size > MAX_FILE_BYTES) return { ...base, skipped: 'too-large' };

  try {
    const { excerpt, totalLines } = excerptHead(await fs.readTextFile(path));
    return { ...base, excerpt, totalLines, truncated: totalLines > MAX_INJECT_LINES };
  } catch {
    return { ...base, skipped: 'unreadable' };
  }
}

/** 主记忆文件缓存（每个 MEMORY.md 一个对象，缓存解析后的结果） */
const mainCache = new FileSetCache<AgentMemoryMain>({
  // 成员固定为 MEMORY.md，这里的 list 只服务于 collect()，实际调用走 collectPaths
  list: async (dir) => [posix.join(dir, MEMORY_FILE)],
  load: loadMemoryMain,
});

/**
 * 加载 Agent 的个人记忆。
 *
 * - agentId 非法（含路径分隔符等）时返回 null；
 * - 目录不存在或没有任何文件时返回 null；
 * - 主文件未变化时直接复用上次的解析结果，不重复读取与截断；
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
  if (!isValidAgentId(agentId)) return null;

  const fs = options.fs ?? localFilesystem;
  const tildeDir = agentSubDir(agentId, 'memory', options.homeRoot);
  const absoluteDir = expandHome(tildeDir);
  const absoluteFile = posix.join(absoluteDir, MEMORY_FILE);

  let entries: Awaited<ReturnType<Filesystem['readDir']>>;
  try {
    entries = await fs.readDir(absoluteDir);
  } catch {
    return null;
  }

  const files = entries.filter((entry) => entry.isFile);
  if (files.length === 0) return null;

  // 其它文件只需要名字：不读内容，也不需要 stat
  const others = files
    .map((entry) => entry.name)
    .filter((name) => name !== MEMORY_FILE)
    .sort();

  // 只有主文件走签名校验与解析缓存
  const hasMemoryFile = files.some((entry) => entry.name === MEMORY_FILE);
  const main = hasMemoryFile
    ? ((await mainCache.collectPaths(absoluteDir, [absoluteFile], fs)).get(absoluteFile) ?? null)
    : null;

  const base = {
    dir: tildeDir,
    absoluteDir,
    absoluteFile,
    hasMemoryFile,
    others,
  };

  if (!main) {
    return { ...base, excerpt: '', totalLines: 0, truncated: false, bytes: 0 };
  }

  return {
    ...base,
    excerpt: main.excerpt,
    totalLines: main.totalLines,
    truncated: main.truncated,
    bytes: main.bytes,
    skipped: main.skipped,
  };
}

/**
 * 清理个人记忆缓存。
 *
 * @param agentId - 指定 Agent；省略时清空全部（如测试或主页根目录切换场景）
 */
export function clearAgentMemoryCache(agentId?: string): void {
  if (agentId === undefined) {
    mainCache.clear();
    return;
  }
  mainCache.clearBySuffix(`/${agentId}/memory`);
}