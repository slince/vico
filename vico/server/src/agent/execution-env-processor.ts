/**
 * ExecutionEnvProcessor — 告诉模型「命令实际跑在哪台机器、什么系统」。
 *
 * 会话的执行环境可以不是 master 本机（远端执行环境，见
 * `docs/feature/remote-execution-environments.md`）。模型看不到这一点，只能按训练得到的
 * 直觉写字面命令，而 mac 与 linux 的 CLI 差异不小（GNU `sed -i` 需要 `-i ''`、`date`/`stat`
 * 参数不同、`gsed` vs `sed`），写错就是一轮白跑。
 *
 * 这里只补充**一个事实**：目标机器的平台。路径不在这里讲——会话 `workspace` 本身就是那台
 * 机器上的目录，`SystemPromptProcessor` 已经把它写进 `Your current working directory is …`，
 * 再做路径换算或让它「感知多个环境」都是多余的。
 *
 * 平台从哪来：
 * - 远端环境：daemon 启动时上报 `EnvInfo`，`platform` 是执行侧的 `os.platform()`
 *   （`packages/daemon/src/daemon.ts`），master 侧用 `ExecHub.envOf(envId)` 取；
 * - 本机：`process.platform`（工具就派生在 server 进程里）。
 *
 * 该环境不在线时不写 section：此时工具调用会拿到 `ENV_OFFLINE` 的明确报错，再补一句平台
 * 只会让人误以为它可用。
 */
import { Priority, type ContextProcessor, type ModelRequestContext } from '@vico/context';
import { EXECUTION_ENV_METADATA_KEY } from '@vico/utils';
import type { Next } from '@vico/utils';
import type { EnvInfo } from '@vico/wire';

/** 环境信息查询函数（可注入，便于测试） */
export type EnvLookup = (envId: string) => EnvInfo | undefined;

export class ExecutionEnvProcessor implements ContextProcessor {
  readonly name = 'execution-env';
  /** 紧跟在 workspace 说明（HIGH - 100）之后：先给目录，再给「这台机器是什么系统」 */
  readonly priority = Priority.HIGH - 95;

  /**
   * @param envOf - 按 envId 查远端环境信息
   * @param localPlatform - 本机平台标识，默认取当前进程
   */
  constructor(
    private readonly envOf: EnvLookup = () => undefined,
    private readonly localPlatform: string = process.platform,
  ) {}

  async handle(ctx: ModelRequestContext, next: Next): Promise<void> {
    const envId = ctx.session?.thread?.metadata?.[EXECUTION_ENV_METADATA_KEY] as string | undefined;

    if (!envId) {
      ctx.systemPrompt.registerSection('execution-env', [
        `Shell commands and file tools execute on this host, a \`${this.localPlatform}\` machine. Follow that platform's CLI and path conventions.`,
      ]);
      await next();
      return;
    }

    const env = this.envOf(envId);
    if (!env) {
      await next();
      return;
    }

    ctx.systemPrompt.registerSection('execution-env', [
      `Shell commands and file tools execute on a \`${env.platform}\` machine named "${env.name}", not on this host. Follow that platform's CLI and path conventions (flags differ between macOS/BSD and Linux/GNU, e.g. \`sed -i\`).`,
    ]);

    await next();
  }
}
