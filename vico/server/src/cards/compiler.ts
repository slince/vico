import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build, type Plugin } from 'esbuild';
import type { Logger } from 'pino';

import type { CardsConfig } from '../config/schemas.js';
import type { CardPackage } from './manifest.js';
import { expandPath } from './registry.js';

/** 卡片前端运行时名（web 侧注入到 globalThis 上） */
export const CARD_RUNTIME_NAME = '__VICO_CARDS_RUNTIME__';
/** 卡片可用的服务端 SDK 模块名 */
export const CARD_SERVER_SDK = 'vico:server';

/** SDK 入口（不带扩展名，交给 esbuild 解析 .ts / .js，兼容 tsx 与 dist 两种运行形态） */
const SERVER_SDK_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'sdk-server');

/** 服务端 `load()` 的入参 */
export interface CardLoadContext<C = Record<string, unknown>> {
  /** 该卡片实例的配置（`card.json` 的 defaultConfig 叠加用户修改） */
  config: C;
  /** 当前用户 id（卡片按用户取数时可用来隔离；注意此时应关闭缓存） */
  userId: string;
}

/** 卡片服务端模块契约 */
export interface CardServerModule {
  load?: (ctx: CardLoadContext) => Promise<unknown> | unknown;
}

/** web 侧注入给卡片的 React（避免卡片打包自己的 React 实例） */
const REACT_HOOKS = [
  'useState',
  'useEffect',
  'useMemo',
  'useCallback',
  'useRef',
  'useContext',
  'useReducer',
  'useLayoutEffect',
  'useId',
  'createContext',
  'forwardRef',
  'memo',
  'Fragment',
  'Suspense',
  'useSyncExternalStore',
] as const;

function reactShimSource(): string {
  const lines = [
    `const rt = globalThis.${CARD_RUNTIME_NAME};`,
    'if (!rt) throw new Error("card runtime 未注入：请通过宿主加载卡片");',
    'export default rt.React;',
    'export const React = rt.React;',
  ];
  for (const hook of REACT_HOOKS) {
    lines.push(`export const ${hook} = rt.React.${hook};`);
  }
  return lines.join('\n');
}

function jsxRuntimeShimSource(): string {
  return [
    `const rt = globalThis.${CARD_RUNTIME_NAME};`,
    'if (!rt) throw new Error("card runtime 未注入：请通过宿主加载卡片");',
    'export const jsx = rt.jsxRuntime.jsx;',
    'export const jsxs = rt.jsxRuntime.jsxs;',
    'export const Fragment = rt.jsxRuntime.Fragment;',
  ].join('\n');
}

/** 把 `vico:*` 虚拟模块与 react 家族指向宿主提供的运行时 */
function runtimePlugin(): Plugin {
  const virtual: Record<string, () => string> = {
    'vico:cards-runtime': () =>
      [
        `const rt = globalThis.${CARD_RUNTIME_NAME};`,
        'if (!rt) throw new Error("card runtime 未注入：请通过宿主加载卡片");',
        'export default rt;',
      ].join('\n'),
    react: reactShimSource,
    'react/jsx-runtime': jsxRuntimeShimSource,
    'react/jsx-dev-runtime': jsxRuntimeShimSource,
  };

  return {
    name: 'vico-card-runtime',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^(vico:.*|react(\/jsx-(dev-)?runtime)?|react-dom(\/.*)?)$/ }, (args) => {
        if (args.path === 'react-dom' || args.path.startsWith('react-dom/')) {
          return { errors: [{ text: '卡片不允许直接使用 react-dom，请通过宿主运行时' }] };
        }
        if (!virtual[args.path]) return undefined;
        return { path: args.path, namespace: 'vico-card-runtime' };
      });
      buildApi.onLoad({ filter: /.*/, namespace: 'vico-card-runtime' }, (args) => ({
        contents: virtual[args.path]?.() ?? '',
        loader: 'js',
      }));
    },
  };
}

export class CardCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardCompileError';
  }
}

/**
 * 卡片编译器：把卡片目录里的 `.tsx` / `.ts` 编译成可被浏览器 / Node 直接加载的 ESM，
 * 结果按「卡片内容指纹」落到磁盘缓存，指纹变了才重新编译。
 */
export class CardCompiler {
  /** 已 import 的服务端模块（key = 缓存文件绝对路径，含指纹，天然随内容失效） */
  private readonly serverModules = new Map<string, Promise<CardServerModule>>();

  constructor(
    private readonly config: CardsConfig,
    private readonly logger: Logger,
  ) {}

  /** 缓存目录绝对路径 */
  private get cacheRoot(): string {
    return expandPath(this.config.cache_dir);
  }

  private targetPath(pkg: CardPackage, kind: 'web' | 'server'): string {
    const ext = kind === 'web' ? 'mjs' : 'mjs';
    return join(this.cacheRoot, pkg.manifest.id, `${pkg.version}.${kind}.${ext}`);
  }

  /**
   * 编译卡片前端产物，返回可直接 `import()` 的文件路径。
   * 已存在（同指纹）时直接复用磁盘缓存。
   */
  async compileWeb(pkg: CardPackage): Promise<string> {
    const outfile = this.targetPath(pkg, 'web');
    if (existsSync(outfile)) return outfile;

    const entry = pickEntry(pkg.dir, ['web.tsx', 'web.ts']);
    if (!entry) throw new CardCompileError(`卡片 ${pkg.manifest.id} 缺少 web.tsx`);

    mkdirSync(join(this.cacheRoot, pkg.manifest.id), { recursive: true });
    const result = await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      target: ['es2022'],
      plugins: [runtimePlugin()],
      // 卡片写死自己的依赖会被一起打包；React 由宿主运行时提供
      external: [],
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      legalComments: 'none',
      sourcemap: false,
      minify: false,
    }).catch((err: unknown) => {
      throw new CardCompileError(formatBuildError(pkg.manifest.id, err));
    });

    this.logger?.info(
      { card: pkg.manifest.id, outfile, warnings: result.warnings.length },
      'card web bundle compiled',
    );
    return outfile;
  }

  /**
   * 编译并加载卡片后端模块（带内存缓存，指纹变化时产生新模块）。
   */
  async loadServer(pkg: CardPackage): Promise<CardServerModule> {
    const outfile = this.targetPath(pkg, 'server');
    const cached = this.serverModules.get(outfile);
    if (cached) return cached;

    const pending = (async () => {
      if (!existsSync(outfile)) {
        const entry = pickEntry(pkg.dir, ['server.ts', 'server.js']);
        if (!entry) throw new CardCompileError(`卡片 ${pkg.manifest.id} 缺少 server.ts`);
        mkdirSync(join(this.cacheRoot, pkg.manifest.id), { recursive: true });
        await build({
          entryPoints: [entry],
          outfile,
          bundle: true,
          format: 'esm',
          platform: 'node',
          target: ['node20'],
          // 依赖交给 Node 解析（缓存目录在 server 包内，能命中 node_modules）
          packages: 'external',
          alias: { [CARD_SERVER_SDK]: SERVER_SDK_PATH },
          plugins: [runtimePlugin()],
          logLevel: 'silent',
          sourcemap: false,
        }).catch((err: unknown) => {
          throw new CardCompileError(formatBuildError(pkg.manifest.id, err));
        });
      }
      const mod = (await import(pathToFileURL(outfile).href)) as CardServerModule;
      return mod;
    })();

    this.serverModules.set(outfile, pending);
    // 编译失败不留下坏缓存，下次请求重试
    pending.catch(() => this.serverModules.delete(outfile));
    return pending;
  }
}

function pickEntry(dir: string, candidates: string[]): string | undefined {
  for (const name of candidates) {
    const file = join(dir, name);
    if (existsSync(file)) return file;
  }
  return undefined;
}

function formatBuildError(cardId: string, err: unknown): string {
  const errors = (err as { errors?: { text: string; location?: { line?: number } | null }[] }).errors;
  if (Array.isArray(errors) && errors.length > 0) {
    return `卡片 ${cardId} 编译失败：${errors
      .map((item) => `${item.text}${item.location?.line ? `（第 ${item.location.line} 行）` : ''}`)
      .join('；')}`;
  }
  return `卡片 ${cardId} 编译失败：${err instanceof Error ? err.message : String(err)}`;
}
