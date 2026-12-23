import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

/**
 * 打包后的 Electron 进程继承的是 launchd 的最小 PATH（/usr/bin:/bin:/usr/sbin:/sbin），
 * 导致 server 里调用的 git / node / rg 等外部命令全部找不到。
 * 这里补齐常见安装位置；完整的登录 shell PATH 探测留到后续阶段。
 */
const EXTRA_PATH = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/local/sbin',
  join(homedir(), '.local/bin'),
  join(homedir(), '.bun/bin'),
  join(homedir(), '.volta/bin'),
];

export function buildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const part = (base.PATH ?? '').split(':').filter(Boolean);
  const merged = [...part];
  for (const dir of EXTRA_PATH) {
    if (!merged.includes(dir) && existsSync(dir)) merged.push(dir);
  }
  return {...base, PATH: merged.join(':')};
}
