/**
 * Vico 框架工具集 — 暴露全局 Skill 列表与 ThreadStore 访问。
 *
 * Agent 装配已收进 `AgentFactory`（`create` / `createIfAbsent`），这里只保留
 * 不依赖 Agent 生命周期的容器查询辅助。
 */
import type {Skill} from '@vico/skill';
import type {ThreadStore} from '@vico/thread';
import {getContainer} from '../container.js';

/** 列出当前可用的全部 Skill（来自 boot 容器的 skills 注册表，动态 loader 在此刷新） */
export async function listSkills(): Promise<Skill[]> {
  return (await getContainer().resolve('skills')).listAll();
}

/** 获取 boot 容器装配的全局 ThreadStore（thread 后端由 storage 配置决定） */
export function getThreadStore(): ThreadStore {
  return getContainer().get('thread');
}