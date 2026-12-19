import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import pino from 'pino';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {CardRegistry} from '../registry.js';

const logger = pino({level: 'silent'});

let root: string;

/** 往临时目录里写一张卡片 */
function writeCard(id: string, manifest: Record<string, unknown>, extra: {web?: boolean; server?: boolean} = {}) {
  const dir = join(root, id);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'card.json'), JSON.stringify(manifest));
  if (extra.web) writeFileSync(join(dir, 'web.tsx'), 'export default function Card() { return null; }');
  if (extra.server) writeFileSync(join(dir, 'server.ts'), 'export async function load() { return 1; }');
  return dir;
}

const manifest = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: {'zh-CN': '测试', en: 'Test'},
  ...over,
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vico-cards-'));
});

afterEach(() => {
  rmSync(root, {recursive: true, force: true});
});

describe('CardRegistry', () => {
  it('扫描目录并读出清单、入口与内容指纹', () => {
    writeCard('weather', manifest('weather', {title: '天气', size: 'half'}), {web: true, server: true});
    const registry = new CardRegistry({scan_paths: [root], cache_dir: join(root, '.cache')}, logger);

    const {cards, errors} = registry.scan();
    expect(errors).toEqual([]);
    expect(cards).toHaveLength(1);
    expect(cards[0].manifest.id).toBe('weather');
    expect(cards[0].manifest.size).toBe('half');
    expect(cards[0].hasWeb).toBe(true);
    expect(cards[0].hasServer).toBe(true);
    expect(cards[0].version).toMatch(/^[0-9a-f]{12}$/);
  });

  it('目录名与 id 不一致时记为错误，不影响其它卡片', () => {
    writeCard('wrong', manifest('other'));
    writeCard('ok', manifest('ok'));
    const registry = new CardRegistry({scan_paths: [root], cache_dir: join(root, '.cache')}, logger);

    const {cards, errors} = registry.scan();
    expect(cards.map((card) => card.manifest.id)).toEqual(['ok']);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('必须与目录名');
  });

  it('清单非法、缺 card.json 的目录被跳过', () => {
    writeCard('bad', {id: 'bad'}); // 缺 title
    mkdirSync(join(root, 'empty-dir'));
    const registry = new CardRegistry({scan_paths: [root], cache_dir: join(root, '.cache')}, logger);

    const {cards, errors} = registry.scan();
    expect(cards).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it('缺 web / server 入口时按空处理', () => {
    writeCard('plain', manifest('plain'));
    const registry = new CardRegistry({scan_paths: [root], cache_dir: join(root, '.cache')}, logger);

    const [card] = registry.scan().cards;
    expect(card.hasWeb).toBe(false);
    expect(card.hasServer).toBe(false);
  });

  it('同名卡片先到先得（后扫描路径不覆盖）', () => {
    const first = join(root, 'first');
    const second = join(root, 'second');
    for (const [base, title] of [
      [first, '先'],
      [second, '后'],
    ] as const) {
      mkdirSync(join(base, 'dup'), {recursive: true});
      writeFileSync(join(base, 'dup', 'card.json'), JSON.stringify(manifest('dup', {title})));
    }

    const registry = new CardRegistry(
      {scan_paths: [first, second], cache_dir: join(root, '.cache')},
      logger,
    );
    const [card] = registry.scan().cards;
    expect(card.manifest.title).toBe('先');
    expect(card.dir.startsWith(first)).toBe(true);
  });

  it('list() 产出的注册表项不含本机绝对路径', () => {
    writeCard('weather', manifest('weather', {config: [{key: 'city', label: '城市', required: true}]}), {
      web: true,
      server: true,
    });
    const registry = new CardRegistry({scan_paths: [root], cache_dir: join(root, '.cache')}, logger);

    const entry = registry.list().cards[0];
    expect(entry.requiresConfig).toBe(true);
    expect(entry.cache).toBe(60);
    expect(JSON.stringify(entry)).not.toContain(root);
  });

  it('内容变化会让指纹变化', async () => {
    const dir = writeCard('weather', manifest('weather'), {web: true});
    const registry = new CardRegistry({scan_paths: [root], cache_dir: join(root, '.cache')}, logger);
    const before = registry.scan().cards[0].version;

    // 改文件大小与 mtime，指纹必须不同
    await new Promise((resolve) => setTimeout(resolve, 10));
    writeFileSync(join(dir, 'web.tsx'), 'export default function Card() { return null; } // changed');
    expect(registry.scan().cards[0].version).not.toBe(before);
  });
});
