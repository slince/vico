// @vico/utils - workspace 路径解析

import { isAbsolute, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

/**
 * 展开路径中的波浪号（~）为用户主目录。
 *
 * @param p - 可能包含 ~ 的路径
 * @returns 展开后的路径（不含 ~ 前缀）
 */
function expandTilde(p: string): string {
  if (p.startsWith('~')) {
    return resolve(homedir(), p.slice(p.startsWith('~/') ? 2 : 1));
  }
  return p;
}

/** workspace 归一化：展开 ~ 并解析为绝对路径 */
function normalizeWorkspace(workspace: string): string {
  return resolve(expandTilde(workspace));
}

/**
 * 将目标路径解析为绝对路径。
 *
 * - 相对路径相对于 workspace 根目录解析
 * - 绝对路径直接使用
 * - 自动展开 workspace 中的 ~ 为用户主目录
 *
 * @deprecated 工具侧请用 {@link resolveToolPath}：它对绝对路径不再要求 workspace 存在。
 * @param workspace - 工作区根路径（可能包含 ~）
 * @param targetPath - 目标路径（相对或绝对）
 * @returns 解析后的绝对路径
 */
export function resolveWorkspacePath(workspace: string, targetPath: string): string {
  if (!workspace) {
    throw new Error('Workspace path is required but not configured. Please configure a workspace for this agent.');
  }
  const ws = normalizeWorkspace(workspace);
  return isAbsolute(targetPath) ? targetPath : resolve(ws, targetPath);
}

/**
 * 工具入参的路径解析：绝对路径（含 `~` 开头）不依赖 workspace，只有相对路径才要求 workspace。
 *
 * 这样「没有配置 workspace 但给了绝对路径」的场景仍可用，避免整组工具因缺省配置全部报错。
 *
 * @param workspace - 当前会话的工作区（可能未配置）
 * @param targetPath - 模型给出的路径，可能是相对路径、绝对路径或 `~/...`
 * @returns 解析后的绝对路径
 * @throws 相对路径且 workspace 未配置时抛出明确错误
 */
export function resolveToolPath(workspace: string | undefined, targetPath: string): string {
  const expanded = expandTilde(targetPath.trim());
  if (isAbsolute(expanded)) return expanded;

  if (!workspace) {
    throw new Error(
      `"${targetPath}" is a relative path, but no workspace is configured for this session. ` +
      'Use an absolute path instead (a leading ~ is supported), or configure a workspace for this agent.',
    );
  }
  return resolve(normalizeWorkspace(workspace), expanded);
}

/**
 * 展示用路径：落在 workspace 内显示相对路径，在 workspace 外或未配置 workspace 时显示绝对路径。
 *
 * 绝对路径入参（不依赖 workspace）必须原样返回，不能退化成 `../../..` 这种相对形式。
 *
 * @param workspace - 当前会话的工作区（可能未配置）
 * @param absPath - 已解析的绝对路径
 * @returns 相对 workspace 的路径，或绝对路径本身
 */
export function displayPath(workspace: string | undefined, absPath: string): string {
  if (!workspace) return absPath;

  const ws = normalizeWorkspace(workspace);
  if (absPath !== ws && !absPath.startsWith(ws.endsWith(sep) ? ws : ws + sep)) {
    return absPath;
  }
  const rel = relative(ws, absPath);
  return rel.length === 0 ? '.' : rel;
}
