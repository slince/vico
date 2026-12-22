/**
 * 轻应用共享类型 — 与后端 `GET /api/v1/apps*` 返回结构一一对应。
 */

/** 应用中心列表/详情中的应用摘要 */
export interface LightAppSummary {
  /** 应用 id（与目录名一致） */
  id: string;
  name: string;
  version: string;
  description: string;
  /** emoji 或相对应用目录的图片路径 */
  icon: string;
  author?: string;
  tags: string[];
  /** 是否已安装 */
  installed: boolean;
  /** 是否启用（仅已安装应用有意义） */
  enabled: boolean;
  hasFrontend: boolean;
  /** 目录里是否有可构建的前端工程（有 build 脚本或 vite 配置） */
  hasFrontendProject: boolean;
  hasServer: boolean;
  /** 前端是否已构建（dist 入口存在） */
  frontendBuilt: boolean;
  /** 开发态前端地址 */
  devUrl?: string;
  dir: string;
  /** 清单解析/校验错误；存在时不可安装 */
  error?: string;
  /** 最近一次构建失败时的输出尾部（服务端内存缓存的构建结果） */
  buildError?: string;
}

/** `POST /api/v1/apps/:id/build` 的返回结构 */
export interface LightAppBuildResult {
  id: string;
  ok: boolean;
  /** 实际执行的命令，如 `pnpm build` */
  command: string;
  durationMs: number;
  /** 合并后的 stdout + stderr（超长时保留尾部） */
  output: string;
  /** 构建后前端入口是否存在 */
  frontendBuilt: boolean;
  /** 前端入口绝对路径 */
  entry: string;
}
