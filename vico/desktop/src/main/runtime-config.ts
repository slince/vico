import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {VicoPaths} from './paths';

/**
 * 首次启动时生成桌面端配置；已有则完全不碰（用户手改过的配置优先）。
 *
 * 数据落点遵循「与 web 版共享 ~/vico」：数据库、skills、apps、cards、app-data 都在
 * ~/vico 下，因此把 web 版 server.config.yaml 的对应项指到同一批路径即可共享全部会话。
 * 缓存与知识库附件这类机器本地内容放在 userData，避免污染共享目录。
 */
function template(paths: VicoPaths): string {
  const shared = paths.sharedRoot;
  return `# Vico 桌面端配置 —— 首次启动自动生成，可自由修改（改完重启应用生效）
server:
  port: 3001
  deploy_mode: private

auth:
  session_expiry_days: 7

database:
  url: "file:${shared}/vico.db"

skills:
  scan_paths:
    - "${shared}/skills"
  compatible: true

apps:
  scan_paths:
    - "${shared}/apps"
  data_dir: "${shared}/app-data"
  auto_build: true
  build_timeout_ms: 180000

cards:
  scan_paths:
    - "${shared}/cards"
  cache_dir: "${join(paths.userData, 'cache/cards')}"

memory:
  ltm_auto_extract: true
  ltm_max_entries: 10000
  semantic: libsql

chat:
  on_disconnect: detach

model:
  context_window: 131072

rag:
  chunk_size: 512
  chunk_overlap: 64
  retrieval_top_k: 5
  embedder: "none"

tool:
  timeout_ms: 30000

fs:
  base_path: "${shared}"

bash:
  backend: local

storage:
  thread: libsql
  checkpoint: libsql
  vector: libsql
  db_service: db
  client_service: client

file_storage:
  type: local
  root: "${join(paths.userData, 'data/storage')}"

agent:
  max_cached: 100

checkpoint:
  ttl_days: 30
`;
}

export function ensureRuntimeDirs(paths: VicoPaths): void {
  const dirs = [
    paths.userData,
    paths.logsDir,
    join(paths.userData, 'data/storage'),
    join(paths.userData, 'cache/cards'),
    paths.sharedRoot,
    join(paths.sharedRoot, 'skills'),
    join(paths.sharedRoot, 'apps'),
    join(paths.sharedRoot, 'cards'),
    join(paths.sharedRoot, 'app-data'),
  ];
  for (const dir of dirs) mkdirSync(dir, {recursive: true});
}

export function ensureConfigFile(paths: VicoPaths): string {
  if (!existsSync(paths.configFile)) {
    mkdirSync(dirname(paths.configFile), {recursive: true});
    writeFileSync(paths.configFile, template(paths), 'utf8');
  }
  return paths.configFile;
}
