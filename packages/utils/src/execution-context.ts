// @vico/utils - 工具执行环境上下文（按会话选择在哪台机器上执行）

import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 会话 metadata 里记录执行环境的键。
 *
 * 放在这里而不是各端各写一个字符串：写入方（chat 接口）、读取方（tool 执行层）
 * 与前端契约必须完全一致，写错一个字母的表现是「静默回到本机执行」。
 */
export const EXECUTION_ENV_METADATA_KEY = 'executionEnvId';

/** 当前上下文里的执行环境。 */
interface ExecutionEnvStore {
  /** 目标环境 id；缺省或为空表示本机 */
  envId?: string;
}

const storage = new AsyncLocalStorage<ExecutionEnvStore>();

/**
 * 在指定执行环境上下文里运行一段逻辑。
 *
 * 只影响 `withExecutionEnv` 内部发起的调用链（工具执行、bash/fs 访问），不改变
 * 任何持久化状态——「当前会话用哪台机器」属于 thread，这一层只负责把结论传下去。
 *
 * @param envId - 目标环境 id；`undefined` / 空串表示本机
 * @param run - 待执行逻辑
 * @returns `run` 的返回值
 */
export function withExecutionEnv<T>(envId: string | undefined, run: () => T): T {
  const normalized = envId?.trim();
  return storage.run({ ...(normalized ? { envId: normalized } : {}) }, run);
}

/** 当前上下文的目标环境 id；本机或未设置时返回 `undefined`。 */
export function currentExecutionEnvId(): string | undefined {
  return storage.getStore()?.envId;
}
