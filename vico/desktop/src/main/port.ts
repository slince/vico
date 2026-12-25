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

/** 试听指定端口：能 listen 就说明空闲（listen 的 host 要与实际监听的一致） */
function isPortFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

/**
 * 优先用偏好端口，被占用再回落到系统随机端口。
 *
 * 固定端口的目的是让「浏览器访问」的地址在重启后保持稳定；端口被别的程序占了
 * （比如同时跑着 web 版 server）不能让应用起不来，所以只做优先而非强制。
 */
export async function pickPort(preferred: number, host = '127.0.0.1'): Promise<number> {
  if (Number.isInteger(preferred) && preferred > 0 && (await isPortFree(preferred, host))) {
    return preferred;
  }
  return pickFreePort();
}
