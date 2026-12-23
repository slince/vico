import {createServer} from 'node:net';

/**
 * 向系统要一个空闲端口。
 *
 * 选「主进程先占端口再让 server 监听它」而不是 `VICO_PORT=0` + 端口文件回读：
 * better-auth 的 `baseURL` / `trustedOrigins` 必须在 server 首个请求前就确定，
 * 而首个请求之前主进程还需要知道 origin 才能 loadURL。提前定端口省掉整条竞态。
 */
export function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('未能分配到空闲端口'))));
    });
  });
}
