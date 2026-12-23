import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Logger } from 'pino';

import type { CardsConfig } from '../config/schemas.js';
import {
  type CardPackage,
  type CardRegistryEntry,
  type CardScanResult,
  cardManifestSchema,
  resolveLocalizedText,
} from './manifest.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
/** 相对路径解析基准：server 包根目录（与运行时 cwd 无关；桌面端由 VICO_SERVER_ROOT 覆盖） */
const SERVER_ROOT =
  process.env.VICO_SERVER_ROOT?.trim() || resolve(__dirname, '../..');

/** 展开 `~` 前缀并按需解析为绝对路径 */
export function expandPath(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return resolve(homedir(), p.slice(2));
  return resolve(SERVER_ROOT, p);
}

/** 参与内容指纹的文件（改任一个都会让前端重新拉 bundle） */
const VERSIONED_FILES = ['card.json', 'web.tsx', 'web.ts', 'server.ts', 'server.js'] as const;

/**
 * 卡片注册表 —— 每次调用都重新扫描文件系统。
 *
 * 与轻应用（`apps/app-manager.ts`）同一思路：不做长期缓存，
 * 新增/修改卡片后刷新页面即可看到，无需重启服务。
 */
export class CardRegistry {
  constructor(
    private readonly config: CardsConfig,
    private readonly logger: Logger,
  ) {}

  /** 扫描全部配置目录 */
  scan(): CardScanResult {
    const cards: CardPackage[] = [];
    const errors: { dir: string; message: string }[] = [];
    const seen = new Set<string>();

    for (const scanPath of this.config.scan_paths) {
      const root = expandPath(scanPath);
      let entries: string[];
      try {
        if (!existsSync(root) || !statSync(root).isDirectory()) continue;
        entries = readdirSync(root);
      } catch {
        // 目录不可读时跳过，不影响其它扫描路径
        continue;
      }

      for (const entry of entries) {
        if (entry.startsWith('.') || entry === 'node_modules' || entry === 'dist') continue;
        const dir = join(root, entry);
        try {
          if (!statSync(dir).isDirectory()) continue;
        } catch {
          continue;
        }
        // 同名卡片先到先得，后扫描路径不覆盖
        if (seen.has(entry)) continue;
        seen.add(entry);

        const manifestPath = join(dir, 'card.json');
        if (!existsSync(manifestPath)) continue;

        try {
          const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
          const manifest = cardManifestSchema.parse(raw);
          if (manifest.id !== basename(dir)) {
            throw new Error(`card.json 中的 id（${manifest.id}）必须与目录名（${basename(dir)}）一致`);
          }
          cards.push({
            manifest,
            dir,
            version: this.fingerprint(dir),
            hasWeb: existsSync(join(dir, 'web.tsx')) || existsSync(join(dir, 'web.ts')),
            hasServer: existsSync(join(dir, 'server.ts')) || existsSync(join(dir, 'server.js')),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          errors.push({ dir, message });
          this.logger?.warn({ dir, message }, 'card manifest invalid');
        }
      }
    }

    cards.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
    return { cards, errors };
  }

  /** 按 id 取卡片包 */
  get(id: string): CardPackage | undefined {
    return this.scan().cards.find((card) => card.manifest.id === id);
  }

  /** 下发给前端的注册表（去掉本机绝对路径等内部字段） */
  list(locale = 'zh-CN'): { cards: CardRegistryEntry[]; errors: { dir: string; message: string }[] } {
    const { cards, errors } = this.scan();
    return {
      cards: cards.map(({ manifest, version, hasWeb, hasServer }) => ({
        id: manifest.id,
        version,
        title: manifest.title,
        description: manifest.description,
        icon: manifest.icon,
        size: manifest.size,
        defaultConfig: manifest.defaultConfig,
        config: manifest.config,
        cache: manifest.cache,
        requiresConfig: manifest.config.some((field) => field.required),
        hasWeb,
        hasServer,
      })),
      errors: errors.map((error) => ({
        // 只暴露目录名，不下发绝对路径
        dir: basename(error.dir),
        message: error.message,
      })),
    };
  }

  /** 卡片内容指纹：相关文件的 mtime + size 拼起来做 sha1 */
  private fingerprint(dir: string): string {
    const hash = createHash('sha1');
    for (const name of VERSIONED_FILES) {
      const file = join(dir, name);
      try {
        const stat = statSync(file);
        hash.update(`${name}:${stat.mtimeMs}:${stat.size};`);
      } catch {
        // 文件不存在就跳过
      }
    }
    return hash.digest('hex').slice(0, 12);
  }
}

/** 供路由直接使用的展示名解析（保持与清单同一份实现） */
export { resolveLocalizedText };
