/**
 * 「连接 master」页的交互逻辑。
 *
 * 刻意用原生 DOM 而不是 React：这个页面只有一个表单，进主界面之后再也用不到，
 * 为它拉一套前端框架/样式体系不划算，也避免和主 web 应用的构建产物体积互相牵连。
 */

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
};

const serverInput = el<HTMLInputElement>('server');
const tokenInput = el<HTMLInputElement>('token');
const execInput = el<HTMLInputElement>('exec');
const sharedLabel = el<HTMLElement>('shared');
const statusEl = el<HTMLElement>('status');
const testButton = el<HTMLButtonElement>('test');
const saveButton = el<HTMLButtonElement>('save');

const api = window.vicoDesktop;

function setStatus(text: string, kind: 'idle' | 'ok' | 'err' = 'idle'): void {
  statusEl.textContent = text;
  statusEl.className = kind === 'idle' ? '' : kind;
}

async function loadState(): Promise<void> {
  if (!api) {
    setStatus('preload 未加载，无法保存配置', 'err');
    saveButton.disabled = true;
    return;
  }
  const state = await api.getConnectState();
  if (!state) {
    setStatus('当前页面无权限修改本机配置', 'err');
    saveButton.disabled = true;
    return;
  }
  serverInput.value = state.serverUrl;
  execInput.checked = state.execEnabled;
  sharedLabel.textContent = `${state.sharedRoot}/desktop.json`;
  if (state.hasToken) tokenInput.placeholder = '已保存，留空则沿用现有令牌';
  setStatus(state.serverUrl ? '已保存' : '未保存');
}

testButton.addEventListener('click', async () => {
  if (!api) return;
  testButton.disabled = true;
  setStatus('测试中…');
  const result = await api.testServer(serverInput.value);
  setStatus(result.detail, result.ok ? 'ok' : 'err');
  testButton.disabled = false;
});

saveButton.addEventListener('click', async () => {
  if (!api) return;
  if (!serverInput.value.trim()) {
    setStatus('请填写 master 地址', 'err');
    return;
  }
  saveButton.disabled = true;
  setStatus('保存中…');
  const result = await api.saveConnect({
    serverUrl: serverInput.value,
    deviceToken: tokenInput.value,
    execEnabled: execInput.checked,
  });
  setStatus(result.detail, result.ok ? 'ok' : 'err');
  if (!result.ok) saveButton.disabled = false;
});

void loadState();
