#!/bin/sh
# Exercise the built desktop image without connecting to a user's live sessions.
set -eu
cd "$(dirname "$0")/.."
docker run --rm -i --network none --user 1001:1001 --entrypoint bash \
  -v "$PWD/examples/collaboration/desktop-viewer.mjs:/tmp/examples/collaboration/desktop-viewer.mjs:ro" \
  "${STUDIO_IMAGE:-axcor-collaboration-studio:local}" -s <<'CONTAINER'
set -eu
export DISPLAY=:99 HOME=/tmp
desktop() {
  dir=/tmp/.runtime/desktops/$1-home
  mkdir -p "$dir"
  printf '%s-Test-123\n' "$1" > "$dir/vnc-password"
  cat "$dir/vnc-password" "$dir/vnc-password" | kasmvncpasswd -u "$1" -w -o "$dir/passwd"
  Xkasmvnc "$2" -geometry 1024x768 -nolisten tcp -UseIPv6 0 -publicIP 127.0.0.1 \
    -SecurityTypes None -DisableBasicAuth 0 -websocketPort "$3" -httpd /usr/share/kasmvnc/www \
    -KasmPasswordFile "$dir/passwd" -sslOnly 0 >"/tmp/$1.log" 2>&1 &
  for i in {1..100}; do
    if xdpyinfo -display "$2" >/dev/null 2>&1; then return; fi
    sleep .1
  done
  exit 1
}
desktop alice :99 16081
desktop bob :98 16082
cat > /tmp/clipboard.mjs <<'JS'
import './examples/collaboration/desktop-viewer.mjs';
import { app, BrowserWindow } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

async function connected(frame) {
  for (let i = 0; i < 80; i++) {
    if (await frame.executeJavaScript(`document.documentElement.classList.contains('noVNC_connected')
      && [...document.querySelectorAll('canvas')].some(c => c.width === 1024 && c.height === 768)`)) return;
    await delay(100);
  }
  assert.fail('Desktop not connected');
}

app.on('login', (event, _contents, details, _info, respond) => {
  const { hostname, port } = new URL(details.url);
  assert.equal(hostname, '127.0.0.1');
  assert.ok(['16081', '16082'].includes(port));
  const name = port === '16081' ? 'alice' : 'bob';
  event.preventDefault();
  respond(name, name + '-Test-123');
});
app.whenReady().then(async () => {
  const windows = BrowserWindow.getAllWindows();
  assert.equal(windows.length, 2);
  for (const window of windows) {
    window.webContents.setBackgroundThrottling(false);
    window.hide();
  }
  await Promise.all(windows.map(w => connected(w.webContents)));
  for (const name of ['alice', 'bob']) {
    assert.doesNotMatch(readFileSync('/tmp/' + name + '.log', 'utf8'), /Authentication attempt failed|blacklisted/);
  }
  const client = windows.find(w => new URL(w.webContents.getURL()).port === '16081');
  assert.ok(windows.some(w => new URL(w.webContents.getURL()).port === '16082'));
  console.log('Both standalone desktops authenticated on the first request');
  const editor = new BrowserWindow();
  await editor.loadURL('data:text/html,<textarea autofocus></textarea>');
  for (const value of ['Latin 123', '你好，协作测试 🚀\n模型 abc', 'café']) {
    let actual;
    for (let i = 0; i < 30; i++) {
      await client.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('#noVNC_clipboard_text');
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('change'));
      })()`);
      await delay(400);
      await editor.webContents.executeJavaScript('document.querySelector("textarea").select()');
      editor.webContents.paste();
      await delay(100);
      actual = await editor.webContents.executeJavaScript('document.querySelector("textarea").value');
      if (actual === value) break;
    }
    assert.equal(actual, value);
  }
  console.log('KasmVNC → Electron UTF-8 paste passed');
  const page = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const evaluate = script => page.webContents.executeJavaScript(script);
  for (const [name, port] of [['alice', 16081], ['bob', 16082]]) {
    await page.loadURL('http://127.0.0.1:' + port + '/pair.html#' + name);
    const frames = page.webContents.mainFrame.frames;
    assert.deepEqual(frames.map(frame => new URL(frame.url).port).sort(), ['16081', '16082']);
    await Promise.all(frames.map(connected));
    const visible = () => evaluate('[...document.querySelectorAll("section")].filter(s => s.offsetWidth).map(s => s.id)');
    assert.deepEqual(await visible(), [name]);
    await evaluate(`document.querySelector('#${name} .both').click()`);
    assert.deepEqual(await visible(), ['alice', 'bob']);
    await evaluate(`document.querySelector('#${name} .single').click()`);
    assert.deepEqual(await visible(), [name]);
    assert.equal(await evaluate(`document.querySelector('#${name} iframe').offsetWidth === innerWidth`), true);
    await Promise.all(frames.map(connected));
    assert.equal(BrowserWindow.getAllWindows().length, 4);
  }
  console.log('Both direct links and single/paired view switching passed');
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
JS
timeout 55 /opt/electron/electron --no-sandbox --disable-gpu /tmp/clipboard.mjs
cat > /tmp/failed-login.mjs <<'JS'
import './examples/collaboration/desktop-viewer.mjs';
import { app, dialog } from 'electron';
import process from 'node:process';
const expected = process.argv.includes('empty') ? /本机保存/ : /401/;
let errors = 0;
dialog.showMessageBox = async (_window, { type, detail }) => {
  errors++;
  if (type !== 'error' || !expected.test(detail) || errors > 1) app.exit(1);
  return { response: 0 };
};
dialog.showErrorBox = () => app.exit(1);
app.on('before-quit', () => {
  if (errors !== 1) app.exit(1);
});
JS
password=/tmp/.runtime/desktops/alice-home/vnc-password
printf 'Rejected-test-only\n' > "$password"
timeout 10 /opt/electron/electron --no-sandbox --disable-gpu /tmp/failed-login.mjs alice rejected
: > "$password"
timeout 10 /opt/electron/electron --no-sandbox --disable-gpu /tmp/failed-login.mjs alice empty
echo 'Rejected and missing desktop passwords each produced a single dialog'
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:16081/)" = 401
test "$(curl -s -H 'Connection: Upgrade' -H 'Upgrade: websocket' -o /dev/null -w '%{http_code}' http://127.0.0.1:16081/websockify)" = 401
CONTAINER
