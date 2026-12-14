/**
 * Agent 个人技能加载 — 读取 `~/vico/agents/{agent-id}/skills` 下的 Skill。
 *
 * LoopAgent 的 skills 在创建时一次性解析并被实例缓存，无法感知运行期新增的技能；
 * 因此这里提供一个可在每个 turn 调用的加载入口，并由 AgentPersonalProcessor 注入提示词与工具。
 *
 * 目录结构约定（与全局技能扫描一致，一级子目录含 SKILL.md 即视为一个技能），
 * 详见 `agent-home.ts`：
 *
 *   ~/vico/agents/{agent-id}/skills/
 *   ├── my-skill/
 *   │   └── SKILL.md
 *   └── ...
 *
 * 缓存是文件级的：每个 SKILL.md 对应一个 `CachedFile`，缓存的是 gray-matter 解析后的
 * `Skill` 对象（含 instructions 全文与 references/scripts/assets 列表）。改动一个技能
 * 只重读重解析它自己，其余技能的解析结果原样保留。
 *
 * 文件访问统一走 `@vico/fs` 的 Filesystem 端口，默认本地实现；接入远程电脑时换适配器即可。
 */
import { posix } from 'node:path';
import { loadSkillFromDir, type Skill } from '@vico/skill';
import { localFilesystem, type Filesystem } from '@vico/fs';
import { FileSetCache } from '../lib/file-set-cache.js';
import { expandHome } from '../lib/path.js';
import { agentSubDir, isValidAgentId } from './agent-home.js';

/** 加载入口的可选参数 */
export interface AgentSkillLoadOptions {
  /** 文件系统实现，默认本地文件系统（远程电脑场景注入对应适配器） */
  fs?: Filesystem;
  /** 个人主页根目录，默认 `~/vico/agents`（测试可注入临时目录） */
  homeRoot?: string;
}

/**
 * 列出技能目录下的候选 SKILL.md 路径。
 *
 * 根目录那个通常不存在，一并列出即可 — 不存在的文件由缓存对象自己跳过，
 * 这样新增技能也能被感知，不需要额外做 exists 探测。
 *
 * @param dir - 技能目录绝对路径
 * @param fs - 文件系统实现
 * @returns 候选 SKILL.md 路径（根目录在首位，子目录按名称排序）
 */
async function listSkillFiles(dir: string, fs: Filesystem): Promise<string[]> {
  const paths = [posix.join(dir, 'SKILL.md')];

  let entries: Awaited<ReturnType<Filesystem['readDir']>>;
  try {
    entries = await fs.readDir(dir);
  } catch {
    return paths;
  }

  const dirs = entries
    .filter((entry) => entry.isDirectory)
    .map((entry) => entry.name)
    .sort();

  for (const name of dirs) {
    paths.push(posix.join(dir, name, 'SKILL.md'));
  }

  return paths;
}

/** 个人技能缓存（文件级，缓存解析后的 Skill 对象） */
const skills = new FileSetCache<Skill>({
  list: listSkillFiles,
  load: async (path, _stat, fs) => {
    try {
      return await loadSkillFromDir(posix.dirname(path), fs);
    } catch {
      // 单个 SKILL.md 解析失败（frontmatter 非法、name 不合规等）不影响其它技能
      return null;
    }
  },
});

/**
 * 加载 Agent 的个人技能。
 *
 * - agentId 非法（含路径分隔符等）时返回空数组；
 * - 目录不存在时返回空数组；
 * - 单个技能未变化时直接复用上次解析出的对象，不重复读取与解析；
 * - 单个 SKILL.md 解析失败跳过，不影响其它技能。
 *
 * 返回值按技能名排序，保证注入提示词的清单顺序稳定。
 *
 * @param agentId - Agent id
 * @param options - 文件系统实现与主页根目录（默认本地文件系统 + `~/vico/agents`）
 * @returns 该 Agent 个人技能列表（可能为空）
 */
export async function loadAgentSkills(
  agentId: string,
  options: AgentSkillLoadOptions = {},
): Promise<Skill[]> {
  if (!isValidAgentId(agentId)) return [];

  const fs = options.fs ?? localFilesystem;
  const dir = expandHome(agentSubDir(agentId, 'skills', options.homeRoot));

  const collected = await skills.collect(dir, fs);
  return [...collected.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 清理个人技能缓存。
 *
 * @param agentId - 指定 Agent；省略时清空全部（如测试或主页根目录切换场景）
 */
export function clearAgentSkillsCache(agentId?: string): void {
  if (agentId === undefined) {
    skills.clear();
    return;
  }
  skills.clearBySuffix(`/${agentId}/skills`);
}