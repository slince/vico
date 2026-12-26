// @vico/bash-tool - Bash 命令执行工具（薄壳，委托 @vico/bash）

import { z } from 'zod';
import type { Tool, ToolCallContext } from '@vico/tool';
import { createTool } from '@vico/tool';
import { resolveToolPath } from '@vico/utils';
import { localCommandExecutor, parseCommand } from '@vico/bash';
import type { CommandExecutor } from '@vico/bash';

const bashParams = z.object({
  command: z.string().describe('The shell command to execute'),
  timeout: z.number().min(1).max(600000).default(120000).describe('Timeout in milliseconds'),
  description: z.string().describe('The intent or purpose of running this command'),
});

/** Bash 工具的结构化输出 */
const bashOutput = z.object({
  stdout: z.string().describe('Standard output of the command'),
  stderr: z.string().describe('Standard error of the command'),
  exitCode: z.number().int().nullable().describe('Process exit code, or null if unavailable'),
});
type BashOutput = z.infer<typeof bashOutput>;

/**
 * 创建 bash 工具。
 *
 * 命令解析与执行全部委托给 {@link @vico/bash}（`parseCommand` + `CommandExecutor`），
 * 本工具仅负责 schema 校验与工作目录解析。
 *
 * @param options - 可注入自定义执行器，缺省使用 `localCommandExecutor`（`/bin/bash -c`）
 * @returns bash 工具
 */
export function createBashTool(
  { executor = localCommandExecutor }: { executor?: CommandExecutor } = {},
): Tool {
  return createTool({
    name: 'bash',
    description:
      'Execute a shell command in the workspace root and return its standard output, standard error and exit code. Supports a timeout (default 120000ms).',
    inputSchema: bashParams,
    outputSchema: bashOutput,
    policy: 'auto',
    kind: 'mutation',
    tags: ['requires-workspace'],
    async execute(args: z.infer<typeof bashParams>, ctx: ToolCallContext): Promise<BashOutput> {
      // workspace 未配置时退回进程 working dir：命令本身没有路径入参，
      // 不能靠「绝对路径」绕开依赖，否则整工具不可用（审批仍由 approvalMode 把关）
      const workspace = ctx.session.workspace;
      const cwd = workspace ? resolveToolPath(workspace, '.') : process.cwd();

      const cmd = parseCommand(args.command, { cwd, timeout: args.timeout });
      // 透传中断信号：远程执行侧据此真的把进程停掉，本地执行器忽略它
      const result = await executor.execute(cmd, { signal: ctx.signal });

      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    },
  });
}

/** 默认 bash 工具单例：以 `/bin/bash -c` 本地执行器派发命令 */
export const bashTool: Tool = createBashTool();
