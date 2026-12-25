import {cpSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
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
  cache_dir: "${join(paths.sharedRoot, 'cache/cards')}"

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
  root: "${paths.storageDir}"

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
    paths.storageDir,
    join(paths.sharedRoot, 'cache/cards'),
    paths.sharedRoot,
    join(paths.sharedRoot, 'skills'),
    join(paths.sharedRoot, 'apps'),
    join(paths.sharedRoot, 'cards'),
    join(paths.sharedRoot, 'app-data'),
  ];
  for (const dir of dirs) mkdirSync(dir, {recursive: true});

  // 老版本附件落在 userData 下，整体拷一份过来（原目录保留，避免误删用户数据）
  const legacyStorage = join(paths.userData, 'data/storage');
  if (!existsSync(join(paths.userData, '.storage-migrated')) && existsSync(legacyStorage)) {
    cpSync(legacyStorage, paths.storageDir, {recursive: true, force: false, errorOnExist: false});
    writeFileSync(join(paths.userData, '.storage-migrated'), new Date().toISOString(), 'utf8');
  }
}

/** 旧版本把配置放在 userData 下，这里兼容一次搬迁 */
const LEGACY_CONFIG = 'server.config.yaml';

/**
 * 老模板里写死在 userData 下的路径，升级后统一改写为 ~/vico 下的新位置。
 * 只替换这两个由模板生成的固定值，用户自定义的其它路径一概不动。
 */
function rewriteLegacyPaths(paths: VicoPaths, text: string): string {
  const pairs: Array<[string, string]> = [
    [join(paths.userData, 'cache/cards'), join(paths.sharedRoot, 'cache/cards')],
    [join(paths.userData, 'data/storage'), paths.storageDir],
  ];
  let next = text;
  for (const [from, to] of pairs) next = next.split(from).join(to);
  return next;
}

export function ensureConfigFile(paths: VicoPaths): string {
  if (!existsSync(paths.configFile)) {
    mkdirSync(dirname(paths.configFile), {recursive: true});

    // 老版本配置还在 userData 里时搬过来（复制而非移动，原文件留作备份），
    // 否则会用模板覆盖掉用户已经改过的配置
    const legacy = join(paths.userData, LEGACY_CONFIG);
    if (existsSync(legacy)) {
      const text = rewriteLegacyPaths(paths, readFileSync(legacy, 'utf8'));
      writeFileSync(paths.configFile, text, 'utf8');
    } else {
      writeFileSync(paths.configFile, template(paths), 'utf8');
    }
    return paths.configFile;
  }

  // 已在 ~/vico 下、但可能是上一个版本按旧模板生成的，就地修正那两处路径
  const current = readFileSync(paths.configFile, 'utf8');
  const next = rewriteLegacyPaths(paths, current);
  if (next !== current) writeFileSync(paths.configFile, next, 'utf8');

  return paths.configFile;
}
