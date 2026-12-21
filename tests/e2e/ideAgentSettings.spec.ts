import { readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test, expect } from '@playwright/test';
import { launchWorkbench, workbenchPage } from './launch';

test('Axcor Agent saves a tested streaming model independently of the workflow service', async () => {
  let scenario = 'success';
  let receivedKey = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    receivedKey = req.headers.authorization === 'Bearer fixture-secret';
    if (scenario === 'auth') {
      await new Promise(resolve => setTimeout(resolve, 600));
      res
        .writeHead(401)
        .end(JSON.stringify({ error: { message: 'Invalid token fixture-secret ' + 'x'.repeat(10000) } }));
      return;
    }
    if (scenario === 'malformed') {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: {"choices":[{"delta":null}]}\n\n');
      return;
    }
    if (scenario === 'offline') {
      req.socket.destroy();
      return;
    }
    if (
      req.url != '/v1/chat/completions' ||
      !input.stream ||
      input.tools?.length !== 1 ||
      input.model !== 'fixture'
    ) {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta: unknown, finish_reason: string | null = null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
    chunk({
      tool_calls: [
        { index: 0, id: 'call1', type: 'function', function: { name: input.tools[0].function.name, arguments: '{' } },
      ],
    });
    chunk({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }, 'tool_calls');
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.setSize(1024, 720)));
    async function open() {
      await page.locator('.rail-settings').click();
      await page.getByRole('dialog').getByRole('button', { name: 'Axcor Agent' }).click({ timeout: 4000 });
    }
    await open();
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    const save = page.getByRole('button', { name: '测试并保存' });
    const key = page.getByLabel('API 密钥', { exact: true });
    const show = page.getByRole('button', { name: '显示 API 密钥' });
    const hide = page.getByRole('button', { name: '隐藏 API 密钥' });
    await expect(page.getByRole('heading', { name: '设置模型' })).toBeVisible();
    await expect(show).toBeDisabled();
    const error = page.locator('#workbench-error-message');
    const close = page.locator('.workbench-dialog[open] .workbench-dialog-actions button');
    const before = await save.boundingBox();
    scenario = 'auth';
    await save.click();
    const busy = page.getByRole('button', { name: '测试中…' });
    await expect(busy).toBeDisabled();
    expect(await busy.boundingBox()).toEqual(before);
    await expect(error).toContainText('认证失败');
    await expect(error).not.toContainText('fixture-secret');
    await close.click();
    for (const [failure, message] of [
      ['offline', '无法连接'],
      ['malformed', '流式工具调用'],
    ]) {
      scenario = failure;
      await save.click();
      await expect(error).toContainText(message);
      await close.click();
      expect(await save.boundingBox()).toEqual(before);
    }
    scenario = 'success';
    await save.click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.reload();
    await open();
    await expect(page.getByLabel('模型', { exact: true })).toHaveValue('fixture');
    const file = path.join(await app.evaluate(({ app }) => app.getPath('userData')), 'ide-agent.json');
    const endpoint = 'http://127.0.0.1:' + address.port + '/v1';
    const saved = async () => JSON.parse(await readFile(file, 'utf8'));
    await app.evaluate(({ safeStorage }) => {
      safeStorage.isEncryptionAvailable = () => false;
    });
    await key.fill('fixture-secret');
    await expect(key).toHaveAttribute('type', 'password');
    await show.click();
    await expect(key).toHaveAttribute('type', 'text');
    await expect(key).toHaveValue('fixture-secret');
    await hide.click();
    await expect(key).toHaveAttribute('type', 'password');
    await expect(key).toHaveValue('fixture-secret');
    await save.click();
    await expect(key).toHaveValue('');
    expect(receivedKey).toBe(true);
    expect(await saved()).toEqual({ endpoint, model: 'fixture', apiKey: 'fixture-secret' });
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await page.evaluate(() => window.ideAgent.read())).toEqual({ endpoint, model: 'fixture', hasKey: true });
    await page.reload();
    await open();
    await expect(key).toHaveAttribute('placeholder', '••••••••••••');
    await expect(key).toHaveValue('');
    await show.click();
    await expect(key).toHaveValue('fixture-secret');
    await expect(key).toHaveAttribute('type', 'text');
    await hide.click();
    await expect(key).toHaveAttribute('type', 'password');
    await expect(key).toHaveValue('');
    receivedKey = false;
    await save.click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    expect(receivedKey).toBe(true);
    const url = page.getByLabel('地址', { exact: true });
    await show.click();
    await expect(key).toHaveValue('fixture-secret');
    await url.fill('http://127.0.0.1:' + address.port + '/v2');
    await expect(show).toBeDisabled();
    await expect(key).toHaveValue('');
    await expect(key).toHaveAttribute('type', 'password');
    scenario = 'auth';
    await save.click();
    await expect(error).toContainText('认证失败');
    expect(receivedKey).toBe(false);
    await close.click();
    expect(await saved()).toEqual({ endpoint, model: 'fixture', apiKey: 'fixture-secret' });
    await url.fill(endpoint);
    scenario = 'success';
    await page.getByLabel('移除已保存密钥').check();
    await save.click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    expect(await saved()).toEqual({ endpoint, model: 'fixture' });
    await writeFile(file, JSON.stringify({ endpoint, model: 'fixture', encrypted: 'legacy' }));
    await page.reload();
    await open();
    await show.click();
    await expect(error).toContainText('重新填写或移除密钥');
    await close.click();
    await expect(key).toHaveAttribute('type', 'password');
    await save.click();
    await expect(error).toContainText('重新填写或移除密钥');
    await close.click();
    expect((await saved()).encrypted).toBe('legacy');
    await key.fill('fixture-secret');
    await save.click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    expect(await saved()).toEqual({ endpoint, model: 'fixture', apiKey: 'fixture-secret' });
    await writeFile(file, JSON.stringify({ endpoint, model: 'fixture', encrypted: 'legacy' }));
    await app.evaluate(({ safeStorage }, endpoint) => {
      safeStorage.isEncryptionAvailable = () => true;
      safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
      safeStorage.decryptString = () => JSON.stringify({ endpoint, key: 'fixture-secret' });
    }, endpoint);
    await page.reload();
    await open();
    await expect(key).toHaveAttribute('placeholder', '••••••••••••');
    expect((await saved()).encrypted).toBe('legacy');
    receivedKey = false;
    await save.click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    expect(receivedKey).toBe(true);
    expect(await saved()).toEqual({ endpoint, model: 'fixture', apiKey: 'fixture-secret' });
  } finally {
    server.close();
    await app.close();
  }
});
