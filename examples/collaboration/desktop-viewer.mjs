// Local KasmVNC client. Studio and the model credentials stay inside their respective desktops.
import { app, BrowserWindow, dialog, screen } from 'electron';
import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../../.runtime/desktops/', import.meta.url));
const ports = { alice: 16081, bob: 16082 };
const selected = process.argv.slice(2).find(value => Object.hasOwn(ports, value));
const peers = selected ? [selected] : Object.keys(ports);
const profile = join(root, 'viewer-' + (selected ?? 'both'));
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);
app.setName('Axcor Studio Desktops');
const windows = new Set();

function authorizeDesktop(session, name) {
  const host = '127.0.0.1:' + ports[name];
  const password = readFileSync(join(root, name + '-home', 'vnc-password'), 'utf8').trim();
  if (!password) throw new Error('Missing desktop password');
  const authorization = 'Basic ' + Buffer.from(name + ':' + password).toString('base64');
  // KasmVNC counts even the initial anonymous Basic challenge towards its lockout threshold.
  session.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    ({ url, requestHeaders }, respond) => {
      const target = new URL(url);
      if (target.host !== host || !['http:', 'ws:'].includes(target.protocol)) return respond({ cancel: true });
      requestHeaders.Authorization = authorization;
      respond({ requestHeaders });
    },
  );
}

async function openDesktop(name, index) {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  const slot = Math.floor(width / peers.length);
  const w = Math.min(slot, 1440);
  const h = Math.min(height, Math.max(510, Math.round(w * 0.625) + 34));
  const origin = 'http://127.0.0.1:' + ports[name];
  const title = (name === 'alice' ? 'Alice · orders' : 'Bob · checkout') + ' — Axcor Studio';
  const window = new BrowserWindow({
    title,
    x: x + slot * index + Math.floor((slot - w) / 2),
    y: y + Math.floor((height - h) / 2),
    width: w,
    height: h,
    backgroundColor: '#151824',
    webPreferences: { partition: 'desktop-' + name, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = window.webContents;
  windows.add(window);
  window.on('closed', () => windows.delete(window));
  window.on('page-title-updated', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  contents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  // Closing a failed HTTP navigation can also reject loadURL before the window is destroyed.
  let closing = false;
  window.once('close', () => {
    closing = true;
  });
  const fail = async detail => {
    if (closing || window.isDestroyed()) return;
    closing = true;
    await dialog.showMessageBox(window, { type: 'error', message: title + ' 无法连接桌面', detail });
    if (!window.isDestroyed()) window.close();
  };
  contents.on('did-navigate', (_event, _url, code) => {
    if (code >= 400) void fail(`HTTP ${code}。请确认桌面密码正确。如果多次尝试登录，请稍后再打开。`);
  });
  try {
    authorizeDesktop(contents.session, name);
    await contents.session.setProxy({ mode: 'direct' });
    await window.loadURL(origin + '/index.html?resize=scale&clipboard_seamless=false');
  } catch {
    await fail('请检查 Docker 容器和本机保存的桌面密码，然后重新打开。');
  }
}

app.on('window-all-closed', () => app.quit());
app
  .whenReady()
  .then(() => Promise.all(peers.map(openDesktop)))
  .catch(() => {
    dialog.showErrorBox('无法连接桌面', '请检查 Docker 容器和桌面登录信息，然后重新打开。');
    app.quit();
  });
