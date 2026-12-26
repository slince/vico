/**
 * Workspace 文件系统 API — 前端文件浏览器后端。
 *
 * 工作目录解析：
 * 1. thread.metadata.workspace（创建会话时选择或通过 chdir 绑定，持久化到 ThreadStore）
 * 2. 空（未绑定：listdir 返回空列表，文件读取返回 404 Workspace not configured）
 *
 * 执行位置：与 bash / fs 工具同一口径 —— 按 `thread.metadata.executionEnvId` 走
 * `filesystem` token（即执行路由器），落盘位置跟着会话的执行环境走。之前这里直接
 * `node:fs` 读写本机磁盘，切到 slave 执行时会出现「agent 改的是远端文件、文件树看的
 * 是本机文件」的自相矛盾。
 */
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

import type { Filesystem } from '@vico/fs';
import { EXECUTION_ENV_METADATA_KEY, resolveWorkspacePath, withExecutionEnv } from '@vico/utils';

import type { Variables } from '../index.js';
import { getAuthContext } from './helpers.js';
import { getContainer } from '../container.js';
import { getThreadStore } from '../lib/utils.js';
import { getThreadWorkspace } from '../lib/workspace.js';

const MAX_READ_BYTES = 1_048_576; // 1 MB

/**
 * 检测文件是否为二进制（null byte 启发式）。
 * 检查缓冲区前 1024 字节中 null 字节的数量，超过 3 个则判定为二进制。
 */
export function isBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024));
  let nullCount = 0;
  for (const byte of sample) {
    if (byte === 0) nullCount++;
    if (nullCount > 3) return true;
  }
  return false;
}

/** 将原始路径解析为绝对路径：~ 展开、相对路径基于 home、最后 resolve 规范化 */
function resolveBrowsePath(rawPath: string): string {
  const absPath = rawPath.startsWith('~')
    ? join(homedir(), rawPath.slice(1))
    : rawPath.startsWith('/')
      ? rawPath
      : join(homedir(), rawPath);
  return resolve(absPath);
}

/**
 * 取线程的执行环境。
 *
 * 与 `@vico/tool` 的 `executionEnvIdOf` 同一口径：只认非空字符串，且全程可选链
 * （老会话没有这个键时按本机执行）。
 */
async function threadExecutionEnvId(threadId: string): Promise<string | undefined> {
  const store = getThreadStore();
  const thread = await store.getThread(threadId);
  const value = thread?.metadata?.[EXECUTION_ENV_METADATA_KEY];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * 在会话的执行环境里执行一段文件操作。
 *
 * 文件系统实现来自 `filesystem` token（执行路由器的门面），所以这里只要把会话的
 * envId 放进上下文，远端路径换算与「环境离线」的错误都由路由层处理。
 *
 * @param threadId - 会话 id
 * @param run - 文件操作
 * @returns `run` 的返回值
 */
async function withThreadFs<T>(threadId: string, run: (fs: Filesystem) => Promise<T>): Promise<T> {
  const envId = await threadExecutionEnvId(threadId);
  const fs = getContainer().get('filesystem');
  return withExecutionEnv(envId, () => run(fs));
}

/**
 * 把文件操作异常映射成 HTTP 状态码。
 *
 * `ENV_OFFLINE` 必须是 503 而不是 500：它是「目标机器没连上」，不是服务端 bug，
 * 前端据此提示用户去启动 daemon（或切回本机）。
 *
 * @param err - 捕获到的异常
 * @returns HTTP 状态码
 */
export function fsErrorStatus(err: unknown): ContentfulStatusCode {
  const code = (err as { code?: string } | undefined)?.code;
  if (code === 'ENV_OFFLINE') return 503;

  const msg = err instanceof Error ? err.message : String(err);
  if (code === 'ENOENT' || /NOT_FOUND|no such file/i.test(msg)) return 404;
  if (/outside|OUTSIDE_WORKSPACE/i.test(msg)) return 403;
  return 500;
}

/**
 * 远端执行时的错误说明。
 *
 * 「文件不存在」在远端几乎总是同一个原因：两台机器各有一份工作区，文件不会自动同步。
 * 只回一句 ENOENT 会让用户以为是 bug，所以把这条背景补进文案。
 */
function withRemoteHint(message: string, envId: string | undefined): string {
  if (!envId) return message;
  return `${message}（该路径已按远端机器的工作区换算；本机文件不会自动同步，远端机器上需单独存在）`;
}

/** 把异常转成响应体文案 */
function fsErrorMessage(err: unknown, fallback: string, envId?: string): string {
  const message = err instanceof Error ? err.message : fallback;
  const code = (err as { code?: string } | undefined)?.code;
  const missing = code === 'ENOENT' || /NOT_FOUND|no such file/i.test(message);
  return missing ? withRemoteHint(message, envId) : message;
}

/**
 * 列出指定目录下的子目录（隐藏点文件），返回浏览结果。
 *
 * 用 `filesystem` 而不是 `node:fs`：选择工作目录时列表可能来自远端机器。
 */
async function listSubDirectories(
  fs: Filesystem,
  absPath: string,
): Promise<
  | { path: string; parent: string; entries: { name: string; isDirectory: boolean }[] }
  | { error: string; status: 400 | 404 }
> {
  if (!(await fs.exists(absPath))) return { error: 'Directory not found', status: 404 };

  const stat = await fs.stat(absPath);
  if (!stat.isDirectory) return { error: 'Not a directory', status: 400 };

  const raw = await fs.readDir(absPath);
  const entries = raw
    .filter((e) => e.isDirectory && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, isDirectory: true }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { path: absPath, parent: dirname(absPath), entries };
}

/** 将 workspace 路径写入 thread.metadata */
async function bindThreadWorkspace(threadId: string, workspace: string): Promise<void> {
  const store = getThreadStore();

  const thread = await store.getThread(threadId);
  const metadata = { ...(thread?.metadata ?? {}), workspace };
  await store.updateThread(threadId, { metadata });
}

/** 清除 thread.metadata.workspace */
async function unbindThreadWorkspace(threadId: string): Promise<void> {
  const store = getThreadStore();

  const thread = await store.getThread(threadId);
  if (!thread?.metadata?.workspace) return;

  const metadata = { ...thread.metadata };
  delete metadata.workspace;
  await store.updateThread(threadId, { metadata });
}

export function fsRoutes(app: Hono<{ Variables: Variables }>) {
  /**
   * GET /api/v1/threads/:threadId/fs/listdir?path=
   *
   * 列指定路径下的条目（目录 + 文件）。path 为相对当前工作目录的路径，
   * 省略 = 工作目录根。返回 entries 含 name / isDirectory / size，目录优先 + 字母序。
   */
  app.get('/api/v1/threads/:threadId/fs/listdir', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    const subPath = c.req.query('path') || '';
    const envId = await threadExecutionEnvId(threadId);
    const workspace = await getThreadWorkspace(threadId);
    if (!workspace) return c.json({ entries: [], path: '.' });

    try {
      const absPath = subPath
        ? resolveWorkspacePath(workspace, subPath)
        : resolve(workspace, '.');

      const result = await withThreadFs(threadId, async (fs) => {
        // 目录不存在按「空目录」处理：刚绑定时目录可能还没建好，报错没有价值
        if (!(await fs.exists(absPath))) return { entries: [], path: subPath || '.' };

        const stat = await fs.stat(absPath);
        if (!stat.isDirectory) return { error: 'Not a directory' as const };

        const raw = await fs.readDir(absPath);
        const entries = await Promise.all(
          raw
            .filter((e) => !e.name.startsWith('.'))
            .map(async (e) => {
              const entry: { name: string; isDirectory: boolean; size?: number } = {
                name: e.name,
                isDirectory: e.isDirectory,
              };
              if (e.isFile) {
                // 单个文件 stat 失败（并发删除等）不应让整列表挂掉
                try {
                  entry.size = (await fs.stat(join(absPath, e.name))).size;
                } catch { /* ignore */ }
              }
              return entry;
            }),
        );

        entries.sort((a, b) => {
          if (a.isDirectory && !b.isDirectory) return -1;
          if (!a.isDirectory && b.isDirectory) return 1;
          return a.name.localeCompare(b.name);
        });

        return { entries, path: subPath || '.', cwd: workspace };
      });

      if ('error' in result) return c.json({ error: result.error }, 400);
      return c.json(result);
    } catch (err) {
      return c.json({ error: fsErrorMessage(err, 'Failed to list directory', envId) }, fsErrorStatus(err));
    }
  });

  /**
   * GET /api/v1/threads/:threadId/fs/browse?path=
   *
   * 浏览目录，供前端文件夹选择器使用。
   * path 为绝对路径（支持 ~ 前缀）；省略时默认当前 workspace，无则回退到 home。
   * 仅返回子目录，隐藏点文件，用于逐级下钻选择目录。
   */
  app.get('/api/v1/threads/:threadId/fs/browse', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    const rawPath = c.req.query('path');
    const envId = await threadExecutionEnvId(threadId);

    try {
      // 未显式给路径时按会话 workspace 起步：远端会话的 workspace 就是远端路径
      let absPath: string;
      if (rawPath) {
        absPath = resolveBrowsePath(rawPath);
      } else {
        const workspace = await getThreadWorkspace(threadId);
        absPath = workspace || homedir();
      }

      const result = await withThreadFs(threadId, (fs) =>
        listSubDirectories(fs, resolve(absPath)),
      );
      if ('error' in result) {
        return c.json({ error: withRemoteHint(result.error, envId) }, result.status);
      }
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: fsErrorMessage(err, 'Failed to browse directory', envId) },
        fsErrorStatus(err),
      );
    }
  });

  /**
   * GET /api/v1/fs/browse?path=
   *
   * 全局目录浏览端点，供新会话（尚无真实 threadId）选择 workspace 使用。
   * 此时还没有会话，也就没有执行环境，固定走本机（master）。
   * path 为绝对路径（支持 ~ 前缀 / 相对 home）；省略时默认 home。
   * 仅返回子目录，隐藏点文件，用于逐级下钻选择目录。
   */
  app.get('/api/v1/fs/browse', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const rawPath = c.req.query('path');
    const absPath = rawPath ? resolveBrowsePath(rawPath) : resolve(homedir());

    try {
      // 无会话上下文 → 路由器解析为本机
      const fs = getContainer().get('filesystem');
      const result = await listSubDirectories(fs, absPath);
      if ('error' in result) return c.json({ error: result.error }, result.status);
      return c.json(result);
    } catch (err) {
      return c.json({ error: fsErrorMessage(err, 'Failed to browse directory') }, fsErrorStatus(err));
    }
  });

  /**
   * GET /api/v1/threads/:threadId/fs/read?path=
   *
   * 读取工作目录内的文本文件。二进制文件返回提示文本。
   * 文件超过 1MB 或 50000 字符会被截断。
   */
  app.get('/api/v1/threads/:threadId/fs/read', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    const filePath = c.req.query('path');
    if (!filePath) return c.json({ error: 'path is required' }, 400);

    const envId = await threadExecutionEnvId(threadId);
    const workspace = await getThreadWorkspace(threadId);
    if (!workspace) return c.json({ error: 'Workspace not configured' }, 404);

    try {
      const absPath = resolveWorkspacePath(workspace, filePath);

      return await withThreadFs(threadId, async (fs) => {
        const stat = await fs.stat(absPath);
        if (!stat.isFile) return c.json({ error: 'Not a file' }, 400);
        if (stat.size > MAX_READ_BYTES) {
          return c.json(
            { error: `File too large (${(stat.size / 1024 / 1024).toFixed(2)} MB > 1 MB limit)` },
            413,
          );
        }

        const buffer = Buffer.from(await fs.readFile(absPath));
        if (isBinary(buffer)) {
          return c.json({
            path: filePath,
            absolutePath: absPath,
            content: `[Binary file: ${filePath} (${stat.size} bytes)]`,
            type: 'binary',
            size: stat.size,
            truncated: false,
            cwd: workspace,
          });
        }

        const raw = buffer.toString('utf-8');
        const MAX_CHARS = 50_000;
        const truncated = raw.length > MAX_CHARS;
        const content = truncated
          ? raw.slice(0, MAX_CHARS) + `\n\n[TRUNCATED at ${MAX_CHARS} chars]`
          : raw;

        return c.json({
          path: filePath,
          absolutePath: absPath,
          content,
          type: 'text',
          size: stat.size,
          truncated,
          cwd: workspace,
        });
      });
    } catch (err) {
      return c.json({ error: fsErrorMessage(err, 'Failed to read file', envId) }, fsErrorStatus(err));
    }
  });

  /**
   * POST /api/v1/threads/:threadId/fs/write
   *
   * 写入工作目录内的文件（自动创建父目录）。
   * Body: { path: string, content: string }
   */
  app.post('/api/v1/threads/:threadId/fs/write', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    const raw = await c.req.json().catch(() => null);
    if (!raw || !raw.path || typeof raw.content !== 'string') {
      return c.json({ error: 'Invalid body: path and content required' }, 400);
    }

    const { path: filePath, content } = raw as { path: string; content: string };
    const envId = await threadExecutionEnvId(threadId);
    const workspace = await getThreadWorkspace(threadId);
    if (!workspace) return c.json({ error: 'Workspace not configured' }, 404);

    try {
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > 100 * 1024) {
        return c.json({ error: `Content too large (${(bytes / 1024).toFixed(1)} KB > 100 KB limit)` }, 413);
      }

      const absPath = resolveWorkspacePath(workspace, filePath);
      await withThreadFs(threadId, async (fs) => {
        await fs.mkdir(dirname(absPath), { recursive: true });
        await fs.writeFile(absPath, content);
      });

      return c.json({
        path: filePath,
        absolutePath: absPath,
        cwd: workspace,
        bytes,
      });
    } catch (err) {
      return c.json({ error: fsErrorMessage(err, 'Failed to write file') }, fsErrorStatus(err));
    }
  });

  /**
   * POST /api/v1/threads/:threadId/fs/chdir
   *
   * 切换线程的工作目录，持久化到 thread.metadata.workspace。
   * Body: { path: string }
   */
  app.post('/api/v1/threads/:threadId/fs/chdir', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    const raw = await c.req.json().catch(() => null);
    if (!raw || typeof raw.path !== 'string') {
      return c.json({ error: 'Invalid body: path required' }, 400);
    }

    const targetPath = raw.path as string;
    let absPath: string;
    try {
      if (targetPath.startsWith('~')) {
        absPath = join(homedir(), targetPath.slice(1));
      } else if (targetPath.startsWith('/')) {
        absPath = targetPath;
      } else {
        absPath = join(homedir(), targetPath);
      }
    } catch {
      return c.json({ error: 'Invalid path' }, 400);
    }

    try {
      // 绑定前先确认目标目录存在，且按会话执行环境判断（远端会话要检查远端磁盘）
      const state = await withThreadFs(threadId, async (fs) => {
        if (!(await fs.exists(absPath))) return 'missing' as const;
        const stat = await fs.stat(absPath);
        return stat.isDirectory ? ('dir' as const) : ('not-dir' as const);
      });
      if (state === 'missing') return c.json({ error: 'Directory not found' }, 404);
      if (state === 'not-dir') return c.json({ error: 'Not a directory' }, 400);
    } catch (err) {
      return c.json({ error: fsErrorMessage(err, 'Failed to bind workspace') }, fsErrorStatus(err));
    }

    await bindThreadWorkspace(threadId, absPath);

    return c.json({
      cwd: absPath,
      bound: true,
    });
  });

  /**
   * GET /api/v1/threads/:threadId/fs/chdir
   *
   * 获取当前线程的工作目录信息。
   */
  app.get('/api/v1/threads/:threadId/fs/chdir', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    const workspace = await getThreadWorkspace(threadId);

    // 判断是否显式绑定
    let bound = false;
    const store = getThreadStore();
    const thread = await store.getThread(threadId);
    bound = !!thread?.metadata?.workspace;

    return c.json({
      cwd: workspace || null,
      bound,
      empty: !workspace,
    });
  });

  /**
   * DELETE /api/v1/threads/:threadId/fs/chdir
   *
   * 清除线程的工作目录绑定，回退到默认 workspace。
   */
  app.delete('/api/v1/threads/:threadId/fs/chdir', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('threadId');
    await unbindThreadWorkspace(threadId);

    const workspace = await getThreadWorkspace(threadId);
    return c.json({
      cwd: workspace || null,
      bound: false,
      empty: !workspace,
    });
  });
}
