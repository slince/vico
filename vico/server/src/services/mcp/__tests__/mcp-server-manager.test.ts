// @vico/mcp-server - McpServerManager 单测（内存 libsql，不依赖 server 启动）

import {createClient} from '@libsql/client';
import {drizzle} from 'drizzle-orm/libsql';
import {beforeEach, describe, expect, it} from 'vitest';

import type {AppDb} from '../../../db/db.js';
import {McpServerManager} from '../mcp-server-manager.js';

/** 建一张最小的 mcp_servers 表（与 0028 迁移一致） */
async function createTestDb(): Promise<AppDb> {
  const client = createClient({url: ':memory:'});
  await client.execute(`
    CREATE TABLE mcp_servers (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      enabled integer DEFAULT 1 NOT NULL,
      transport text NOT NULL,
      owner_id text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL
    )
  `);
  await client.execute('CREATE UNIQUE INDEX uq_mcp_servers_name ON mcp_servers (name)');
  return drizzle(client) as unknown as AppDb;
}

/** 记录 reconfigure 调用的假连接池 */
function createFakePool() {
  const calls: {name: string; enabled?: boolean; transportType: string}[][] = [];
  return {
    calls,
    manager: {
      reconfigure: async (servers: {name: string; enabled?: boolean; transport: {type: string}}[]) => {
        calls.push(servers.map((s) => ({
          name: s.name,
          ...(s.enabled !== undefined ? {enabled: s.enabled} : {}),
          transportType: s.transport.type,
        })));
      },
    },
  };
}

const silentLogger = {info: () => {}, warn: () => {}};

const stdioTransport = {type: 'stdio' as const, command: 'node', args: ['server.mjs']};

describe('McpServerManager', () => {
  let db: AppDb;
  let pool: ReturnType<typeof createFakePool>;
  let manager: McpServerManager;

  beforeEach(async () => {
    db = await createTestDb();
    pool = createFakePool();
    manager = new McpServerManager(db, pool.manager as never, silentLogger);
  });

  it('新建后写入 DB 并热灌进连接池', async () => {
    const created = await manager.create({name: 'echo', transport: stdioTransport});

    expect(created.enabled).toBe(true);
    expect(created.transport).toEqual(stdioTransport);
    expect(pool.calls.at(-1)).toEqual([
      {name: 'echo', enabled: true, transportType: 'stdio'},
    ]);
    expect(await manager.list()).toHaveLength(1);
  });

  it('重名抛错（由路由转 409）', async () => {
    await manager.create({name: 'echo', transport: stdioTransport});
    await expect(manager.create({name: 'echo', transport: stdioTransport})).rejects.toThrow(
      '名称已存在',
    );
  });

  it('停用的 server 不进连接池配置', async () => {
    const created = await manager.create({name: 'echo', transport: stdioTransport, enabled: false});
    expect(pool.calls.at(-1)).toEqual([]);
    expect(await manager.toServerConfigs()).toEqual([]);

    await manager.update(created.id, {enabled: true});
    expect(pool.calls.at(-1)).toEqual([
      {name: 'echo', enabled: true, transportType: 'stdio'},
    ]);
  });

  it('改 transport 会被后续同步带上', async () => {
    const created = await manager.create({name: 'echo', transport: stdioTransport});
    await manager.update(created.id, {
      transport: {type: 'http', url: 'https://example.com/mcp'},
    });

    const configs = await manager.toServerConfigs();
    expect(configs[0].transport).toEqual({type: 'http', url: 'https://example.com/mcp'});
    expect(pool.calls.at(-1)?.[0].transportType).toBe('http');
  });

  it('删除后从清单与连接池同时消失', async () => {
    const created = await manager.create({name: 'echo', transport: stdioTransport});
    await manager.delete(created.id);

    expect(await manager.list()).toEqual([]);
    expect(pool.calls.at(-1)).toEqual([]);
  });

  it('连接池未启用时保存不报错（等部署配置打开后生效）', async () => {
    const disabled = new McpServerManager(db, undefined, silentLogger);
    const created = await disabled.create({name: 'echo', transport: stdioTransport});
    expect(created.name).toBe('echo');
    expect(await disabled.list()).toHaveLength(1);
  });
});
