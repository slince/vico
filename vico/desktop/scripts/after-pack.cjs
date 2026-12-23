/**
 * electron-builder 的 extraResources 过滤器会无条件跳过 `node_modules`，
 * 而桌面端 server bundle 恰恰依赖 runtime/node_modules 才能解析第三方包，
 * 所以这里在打包完成后自己整目录复制一遍。
 */
const {cpSync, rmSync} = require('node:fs');
const {join} = require('node:path');

exports.default = async function afterPack(context) {
  const projectDir = context.packager.projectDir;
  const appName = context.packager.appInfo.productFilename;
  const src = join(projectDir, 'runtime');

  const resourcesDir =
    context.electronPlatformName === 'darwin'
      ? join(context.appOutDir, `${appName}.app`, 'Contents', 'Resources')
      : join(context.appOutDir, 'resources');

  const dest = join(resourcesDir, 'vico-runtime');
  rmSync(dest, {recursive: true, force: true});
  cpSync(src, dest, {recursive: true, dereference: false});
  console.log(`  • copied runtime → ${dest}`);
};
