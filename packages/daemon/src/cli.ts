#!/usr/bin/env node
// @vico/daemon - CLI 入口：从环境变量 / 参数读取配置后常驻

import { homedir } from 'node:os';
import { resolve } from 'node:path';

import { VicoDaemon } from './daemon.js';

/**
 * 读取配置。
 *
 * 参数优先级：命令行 flag > 环境变量。刻意不做配置文件：daemon 的配置项很少，
 * 且 token 不该落在磁盘上，交给 supervisor（launchd / systemd）注入环境变量更安全。
 *
 * @returns daemon 配置；必需项缺失时返回 `undefined` 并打印用法
 */
function readOptions(): ConstructorParameters<typeof VicoDaemon>[0] | undefined {
  const flags = parseFlags(process.argv.slice(2));

  const hubUrl = flags['hub-url'] ?? process.env.VICO_DAEMON_HUB_URL;
  const token = flags.token ?? process.env.VICO_DAEMON_TOKEN;
  const workspaceRoot = resolve(
    flags['workspace-root'] ?? process.env.VICO_DAEMON_WORKSPACE ?? homedir(),
  );

  if (!hubUrl || !token) {
    process.stderr.write(
      [
        'vico-daemon: missing configuration',
        '',
        'usage: vico-daemon --hub-url <ws://...> --token <device-token> [--workspace-root <dir>] [--roots <dir,dir>] [--name <label>]',
        '',
        'or via env: VICO_DAEMON_HUB_URL / VICO_DAEMON_TOKEN / VICO_DAEMON_WORKSPACE / VICO_DAEMON_ROOTS / VICO_DAEMON_NAME',
        '',
      ].join('\n'),
    );
    return undefined;
  }

  const roots = (flags.roots ?? process.env.VICO_DAEMON_ROOTS)
    ?.split(',')
    .map((root) => root.trim())
    .filter(Boolean);

  return {
    hubUrl,
    token,
    workspaceRoot,
    ...(roots && roots.length > 0 ? { roots } : {}),
    ...(flags.name ?? process.env.VICO_DAEMON_NAME
      ? { name: (flags.name ?? process.env.VICO_DAEMON_NAME) as string }
      : {}),
  };
}

/**
 * 解析 `--key value` / `--key=value` 形式的参数。
 *
 * @param argv - 参数数组
 * @returns 参数映射（键去掉前导 `--`）
 */
function parseFlags(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg?.startsWith('--')) continue;

    const eq = arg.indexOf('=');
    if (eq > 0) {
      result[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }

    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      result[arg.slice(2)] = next;
      i += 1;
    }
  }

  return result;
}

const options = readOptions();

if (options) {
  const daemon = new VicoDaemon(options);

  process.stdout.write(`vico-daemon: connecting to ${options.hubUrl} as ${daemon.envInfo.envId}\n`);

  daemon.start().then(
    (env) => {
      process.stdout.write(
        `vico-daemon: online as ${env.name} (${env.envId}), workspace ${env.workspaceRoot}\n`,
      );
    },
    (error: unknown) => {
      process.stderr.write(
        `vico-daemon: failed to connect: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );

  const shutdown = (signal: string): void => {
    process.stdout.write(`vico-daemon: received ${signal}, shutting down\n`);
    daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
