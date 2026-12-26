// 远程执行环境与设备管理 API
//
// 与 `vico/server/src/api/exec-environments.ts` 一一对应：
// - environments 是「此刻在线、可被选为执行目标」的机器（进程内快照）；
// - devices 是「发过 token 的设备」（DB 事实来源，含已吊销），用于管理凭证。

import { api } from "./client";

/** 一台在线的执行环境 */
export interface ExecEnvironment {
  envId: string;
  name: string;
  platform: string;
  home: string;
  workspaceRoot: string;
  capabilities: string[];
  version: string;
}

/** 一台已登记的设备（token 所属） */
export interface ExecDevice {
  id: string;
  name: string;
  /** 最近一次连接上报的 envId；从未连上时为 null */
  lastEnvId: string | null;
  online: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

/** 新建设备的响应：`token` 明文只出现这一次 */
export interface ExecDeviceCreated {
  id: string;
  name: string;
  token: string;
  envId: string | null;
  online: boolean;
}

/** 当前用户在线可用的执行环境 */
export function listExecEnvironments(): Promise<ExecEnvironment[]> {
  return api<ExecEnvironment[]>("/exec/environments");
}

/** 当前用户的设备列表（含在线状态） */
export function listExecDevices(): Promise<ExecDevice[]> {
  return api<ExecDevice[]>("/exec/devices");
}

/** 新建设备并签发 token */
export function createExecDevice(name: string): Promise<ExecDeviceCreated> {
  return api<ExecDeviceCreated>("/exec/devices", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

/** 吊销设备（软删，立即失效） */
export function revokeExecDevice(id: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/exec/devices/${id}`, { method: "DELETE" });
}
