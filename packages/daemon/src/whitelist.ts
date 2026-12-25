// @vico/daemon - 工作区白名单：所有落到本机的路径与 cwd 都必须落在白名单根内

import { isAbsolute, relative, resolve, sep } from 'node:path';

import { WireRpcError } from '@vico/wire';

/**
 * 路径白名单。
 *
 * daemon 把本机的命令执行和文件读写能力暴露给了另一端，必须自己先把住准入：
 * master 侧的工作区校验可以被绕过或写错，本机这一层是最后一道防线。
 *
 * 判定用 `path.relative` 而不是字符串 `startsWith`：后者会把 `/home/user-evil`
 * 判进 `/home/user`。
 */
export class PathWhitelist {
  private readonly roots: string[];

  /**
   * @param roots - 允许的根目录（绝对路径），会自动 `resolve` 归一化
   */
  constructor(roots: string[]) {
    if (roots.length === 0) throw new Error('PathWhitelist requires at least one root');

    this.roots = roots.map((root) => resolve(root));
  }

  /** 只读视图，便于日志与诊断。 */
  get allowedRoots(): readonly string[] {
    return this.roots;
  }

  /**
   * 校验路径是否在白名单内，命中则返回归一化后的绝对路径。
   *
   * @param path - 待校验路径
   * @returns 归一化后的绝对路径
   * @throws {WireRpcError} `OUTSIDE_WORKSPACE`——路径越界或不是绝对路径
   */
  resolve(path: string): string {
    if (!isAbsolute(path)) {
      throw new WireRpcError({
        code: 'OUTSIDE_WORKSPACE',
        message: `path must be absolute: ${path}`,
      });
    }

    const target = resolve(path);

    for (const root of this.roots) {
      const rel = relative(root, target);
      // rel === '' 表示就是根目录本身
      if (rel === '' || (!rel.startsWith('..') && !rel.startsWith(`..${sep}`))) {
        return target;
      }
    }

    throw new WireRpcError({
      code: 'OUTSIDE_WORKSPACE',
      message: `path outside allowed roots: ${path}`,
    });
  }
}
