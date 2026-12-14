/**
 * Agent 个人技能加载 — 读取 `~/vico/agents/{agent-id}/skills` 下的 Skill。
 *
 * LoopAgent 的 skills 在创建时一次性解析并被实例缓存，无法感知运行期新增的技能；
 * 因此这里提供一个可在每个 turn 调用的加载入口，并由 AgentPersonalProcessor 注入提示词与工具。
 *
 * 目录结构约定（与全局技能扫描一致，一级子目录含 SKILL.md 即视为一个技能）：
 *
 *   ~/vico/agents/{agent-id}/skills/
 *   ├── my-skill/
 *   │   └── SKILL.md
 *   └── ...
 *
 * 文件访问统一走 `@vico/fs` 的 Filesystem 端口，默认本地实现；将来接入远程电脑时，
 * 换成对应的适配器即可，本模块与上层处理器无需改动。
 *
 * 用「SKILL.md 的 mtime + size」做签名缓存：目录未变化时直接复用上次解析结果，
 * 避免每轮重复读取全部 SKILL.md。
 */
import { resolve } from 'node:path';
import { createFSSkillLoader, type Skill } from '@vico/skill';
import { localFilesystem, type Filesystem } from '@vico/fs';
import { expandHome } from '../lib/path.js';

/** Agent id 允许的字符集（用于路径拼接前的校验，防目录穿越） */
const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 个人主页默认根目录（`~` 形式，与 AgentPersonalProcessor 的约定一致） */
const DEFAULT_HOME_ROOT = '~/vico/agents';

/** 单个 Agent 的技能缓存条目 */
interface CacheEntry {
  /** 目录签名（各 SKILL.md 的 name/mtime/size 汇总） */
  signature: string;
  /** 上次解析结果 */
  skills: Skill[];
}

/** 技能目录（绝对路径）→ 缓存条目 */
const cache = new Map<string, CacheEntry>();

/** 加载入口的可选参数 */
export interface AgentSkillLoadOptions {
  /** 文件系统实现，默认本地文件系统（远程电脑场景注入对应适配器） */
  fs?: Filesystem;
  /** 个人主页根目录，默认 `~/vico/agents`（测试可注入临时目录） */
  homeRoot?: string;
}

/**
 * Agent 个人技能目录（`~` 形式）。
 *
 * @param agentId - Agent id
 * @param homeRoot - 个人主页根目录，默认 `~/vico/agents`
 * @returns 形如 `~/vico/agents/{agent-id}/skills` 的路径
 */
export function agentSkillsDir(agentId: string, homeRoot: string = DEFAULT_HOME_ROOT): string {
  return `${homeRoot.replace(/\/+$/, '')}/${agentId}/skills`;
}

/**
 * 计算技能目录签名：根 SKILL.md 与每个一级子目录下 SKILL.md 的 mtime/size。
 *
 * 目录不存在或不可读时返回空串（视作「无技能」）。
 *
 * @param dir - 技能目录绝对路径
 * @param fs - 文件系统实现
 * @returns 稳定的签名串，无技能时为空串
 */
async function computeSignature(dir: string, fs: Filesystem): Promise<string> {
  const parts: string[] = [];

  /** 收集单个 SKILL.md 的指纹，不存在或不可读时跳过 */
  const addFingerprint = async (label: string, mdPath: string): Promise<void> => {
    try {
      if (!(await fs.exists(mdPath))) return;
      const stat = await fs.stat(mdPath);
      if (stat.isFile) parts.push(`${label}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      /* 单个条目不可读时跳过，不影响其它技能 */
    }
  };

  // 目录本身即一个技能的情况
  await addFingerprint('.', resolve(dir, 'SKILL.md'));

  let entries: Awaited<ReturnType<Filesystem['readDir']>>;
  try {
    entries = await fs.readDir(dir);
  } catch {
    return '';
  }

  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    await addFingerprint(entry.name, resolve(dir, entry.name, 'SKILL.md'));
  }

  parts.sort();
  return parts.join('|');
}

/**
 * 加载 Agent 的个人技能。
 *
 * - agentId 非法（含路径分隔符等）时返回空数组；
 * - 目录不存在时返回空数组，并清理该 agent 的缓存；
 * - 目录签名未变化时直接返回缓存结果；
 * - 单个 SKILL.md 解析失败由 loader 内部跳过，不影响其它技能。
 *
 * @param agentId - Agent id
 * @param options - 文件系统实现与主页根目录（默认本地文件系统 + `~/vico/agents`）
 * @returns 该 Agent 个人技能列表（可能为空）
 */
export async function loadAgentSkills(
  agentId: string,
  options: AgentSkillLoadOptions = {},
): Promise<Skill[]> {
  if (!AGENT_ID_PATTERN.test(agentId)) return [];

  const fs = options.fs ?? localFilesystem;
  const dir = expandHome(agentSkillsDir(agentId, options.homeRoot));
  const signature = await computeSignature(dir, fs);

  // 没有可用技能：清缓存，保证后续新增技能能重新解析
  if (!signature) {
    cache.delete(dir);
    return [];
  }

  const cached = cache.get(dir);
  if (cached && cached.signature === signature) return cached.skills;

  const skills = await createFSSkillLoader([dir], fs)();
  cache.set(dir, { signature, skills });
  return skills;
}

/**
 * 清理个人技能缓存。
 *
 * @param agentId - 指定 Agent；省略时清空全部（如测试或主页根目录切换场景）
 */
export function clearAgentSkillsCache(agentId?: string): void {
  if (agentId === undefined) {
    cache.clear();
    return;
  }
  const suffix = `/${agentId}/skills`;
  for (const key of cache.keys()) {
    if (key.endsWith(suffix)) cache.delete(key);
  }
}