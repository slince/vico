/**
 * `vico:cards-runtime` 的类型入口（仅类型检查用）。
 *
 * 运行时由服务端 esbuild 的 alias 指向一个注入 `globalThis` 的 shim，
 * 这里把它映射到宿主真实的运行时模块，卡片代码就能拿到完整类型。
 */
import type {CardRuntime} from '../vico/web/src/cards/runtime';

declare const rt: CardRuntime;
export default rt;
