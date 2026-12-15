// @vico/fs-tool - glob 查找文件工具
import { z } from 'zod';
import { createTool } from '@vico/tool';
import { resolveToolPath } from '@vico/utils';
import type { ToolCallContext } from '@vico/tool';
import { runRipgrep, toWorkdirRelative } from './ripgrep.js';

const globParams = z.object({
  pattern: z.string().default('*').describe('Glob pattern to match file names'),
  path: z.string().optional().describe('Directory to search (default: workspace root)'),
  limit: z.number().int().default(200).describe('Maximum number of files to return'),
});

/**
 * 目录名排除清单：`--no-ignore --hidden` 会浮出被忽略/隐藏的内容，
 * VCS 元数据与 node_modules 属纯噪音，须显式排除。
 */
const GLOB_DIR_EXCLUDES = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl', 'node_modules'];

/**
 * 构造 rg --files 参数向量。每个受模型控制的值都是独立 argv 元素（无 shell 层），
 * 搜索根放在 `--` 之后，避免 leading-dash 路径被解析为 flag。
 */
function buildGlobArgv(pattern: string, path?: string): string[] {
  return [
    '--files',
    `--glob=${pattern}`,
    '--sort=modified',
    '--no-ignore',
    '--hidden',
    ...GLOB_DIR_EXCLUDES.flatMap((name) => [`--glob=!**/${name}`, `--glob=!**/${name}/**`]),
    ...(path !== undefined ? ['--', path] : []),
  ];
}

const globOutputSchema = z.object({
  root: z.string(),
  paths: z.array(z.string()),
});

type GlobOutput = z.infer<typeof globOutputSchema>;

/**
 * 创建 glob 工具 — 用打包的 ripgrep（rg --files）发现文件，按修改时间排序（最新在前）。
 */
export function createGlobTool() {
  return createTool({
    name: 'glob',
    description:
      'Find files in the workspace by glob pattern, sorted by modification time (newest first). This is the preferred way to locate files by name — use it instead of running find/ls in a shell.',
    inputSchema: globParams,
    outputSchema: globOutputSchema,
    policy: 'auto',
    kind: 'readonly',
    tags: ['requires-workspace'],
    async execute(args: z.infer<typeof globParams>, ctx: ToolCallContext): Promise<GlobOutput> {
      // 绝对搜索路径不依赖 workspace；仅相对路径才要求 workspace。
      // 两者都缺时（无 workspace 且未给 path）退回进程 working dir，避免整工具不可用。
      const workspace = ctx.session.workspace;
      const cwd = workspace ? resolveToolPath(workspace, '.') : process.cwd();
      const searchPath = args.path ? resolveToolPath(workspace, args.path) : undefined;
      const root = searchPath ? toWorkdirRelative(searchPath, cwd) : '.';

      const { stdout, noMatches } = await runRipgrep(buildGlobArgv(args.pattern, searchPath), {
        cwd,
        signal: ctx.signal,
      });

      if (noMatches) return { root, paths: [] };

      const paths: string[] = [];
      for (const line of stdout.split('\n')) {
        if (line.length === 0) continue;
        paths.push(toWorkdirRelative(line, cwd));
      }

      return { root, paths: paths.slice(0, args.limit) };
    },
  });
}
