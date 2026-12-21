/**
 * 卡片目录说明。
 *
 * 卡片运行在宿主里，只能 import 两个虚拟模块：
 * - `vico:cards-runtime`：宿主注入的前端运行时（React / UI / 图标 / 取数 hook）；
 * - `vico:server`：宿主提供的服务端 SDK（取数能力）。
 *
 * 运行时由服务端 esbuild 的 alias 解析；编辑器与类型检查走 `tsconfig.json` 的 `paths`。
 */

export {};
