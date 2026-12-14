/**
 * Agent 个人主页文件系统 API — Agent 对话页右侧「文件」页签的后端。
 *
 * 与线程 workspace 的 fs API 完全独立：这里固定以 Agent 个人主页
 * `~/vico/agents/{agent-id}` 为根（见 agent-personal-processor），不受 thread.metadata.workspace
 * 绑定影响，也不允许越出主页目录。
 */
import { Hono } from 'hono';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import type { Variables } from '../index.js';
import { getAuthContext } from './helpers.js';
import { isBinary } from './fs.js';
import { agentHomePath } from '../agent/agent-personal-processor.js';
import { expandHome } from '../lib/path.js';

const MAX_READ_BYTES = 1_048_576; // 1 MB
const MAX_WRITE_BYTES = 100 * 1024; // 100 KB

/** Agent 个人主页根目录（绝对路径） */
function resolveAgentHome(agentId: string): string {
  return resolve(expandHome(agentHomePath(agentId)));
}

/**
 * 将相对路径解析到 Agent 主页内，并校验不越界。
 * 空路径 = 主页根目录。
 */
function resolveInHome(home: string, relPath: string): string {
  const abs = relPath ? resolve(home, relPath) : home;
  if (abs !== home && !abs.startsWith(home + sep)) {
    throw new Error('Path is outside of agent home');
  }
  return abs;
}

export function agentHomeFsRoutes(app: Hono<{ Variables: Variables }>) {
  /**
   * GET /api/v1/agents/:agentId/home/fs/listdir?path=
   *
   * 列出 Agent 主页下指定目录的条目（目录优先 + 字母序），隐藏点文件。
   * 主页不存在时返回空列表，而不是报错。
   */
  app.get('/api/v1/agents/:agentId/home/fs/listdir', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.param('agentId');
    const subPath = c.req.query('path') || '';
    const home = resolveAgentHome(agentId);

    try {
      const absPath = resolveInHome(home, subPath);
      if (!existsSync(absPath)) return c.json({ entries: [], path: subPath || '.', cwd: home });

      const stat = statSync(absPath);
      if (!stat.isDirectory()) return c.json({ error: 'Not a directory' }, 400);

      const raw = readdirSync(absPath, { withFileTypes: true });
      const entries = raw
        .filter((e) => !e.name.startsWith('.'))
        .map((e) => {
          const entry: { name: string; isDirectory: boolean; size?: number } = {
            name: e.name,
            isDirectory: e.isDirectory(),
          };
          if (e.isFile()) {
            try {
              entry.size = statSync(join(absPath, e.name)).size;
            } catch {
              /* ignore */
            }
          }
          return entry;
        })
        .sort((a, b) => {
          if (a.isDirectory && !b.isDirectory) return -1;
          if (!a.isDirectory && b.isDirectory) return 1;
          return a.name.localeCompare(b.name);
        });

      return c.json({ entries, path: subPath || '.', cwd: home });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to list directory';
      return c.json({ error: msg }, msg.includes('outside') ? 403 : 500);
    }
  });

  /**
   * GET /api/v1/agents/:agentId/home/fs/read?path=
   *
   * 读取主页内的文本文件。二进制文件返回提示文本，超过 1MB / 5 万字符截断。
   */
  app.get('/api/v1/agents/:agentId/home/fs/read', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.param('agentId');
    const filePath = c.req.query('path');
    if (!filePath) return c.json({ error: 'path is required' }, 400);

    const home = resolveAgentHome(agentId);

    try {
      const absPath = resolveInHome(home, filePath);
      const stat = statSync(absPath);
      if (!stat.isFile()) return c.json({ error: 'Not a file' }, 400);
      if (stat.size > MAX_READ_BYTES) {
        return c.json(
          { error: `File too large (${(stat.size / 1024 / 1024).toFixed(2)} MB > 1 MB limit)` },
          413,
        );
      }

      const buffer = readFileSync(absPath);
      if (isBinary(buffer)) {
        return c.json({
          path: filePath,
          absolutePath: absPath,
          content: `[Binary file: ${filePath} (${stat.size} bytes)]`,
          type: 'binary',
          size: stat.size,
          truncated: false,
          cwd: home,
        });
      }

      const raw = buffer.toString('utf-8');
      const MAX_CHARS = 50_000;
      const truncated = raw.length > MAX_CHARS;
      const content = truncated ? raw.slice(0, MAX_CHARS) + `\n\n[TRUNCATED at ${MAX_CHARS} chars]` : raw;

      return c.json({
        path: filePath,
        absolutePath: absPath,
        content,
        type: 'text',
        size: stat.size,
        truncated,
        cwd: home,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to read file';
      return c.json({ error: msg }, msg.includes('outside') ? 403 : 500);
    }
  });

  /**
   * POST /api/v1/agents/:agentId/home/fs/write
   *
   * 写入主页内的文件（自动创建父目录）。Body: { path: string, content: string }
   */
  app.post('/api/v1/agents/:agentId/home/fs/write', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.param('agentId');
    const raw = await c.req.json().catch(() => null);
    if (!raw || !raw.path || typeof raw.content !== 'string') {
      return c.json({ error: 'Invalid body: path and content required' }, 400);
    }

    const { path: filePath, content } = raw as { path: string; content: string };
    const home = resolveAgentHome(agentId);

    try {
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_WRITE_BYTES) {
        return c.json(
          { error: `Content too large (${(bytes / 1024).toFixed(1)} KB > 100 KB limit)` },
          413,
        );
      }

      const absPath = resolveInHome(home, filePath);
      mkdirSync(dirname(absPath), { recursive: true });
      writeFileSync(absPath, content, 'utf8');

      return c.json({ path: filePath, absolutePath: absPath, cwd: home, bytes });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to write file';
      return c.json({ error: msg }, msg.includes('outside') ? 403 : 500);
    }
  });
}