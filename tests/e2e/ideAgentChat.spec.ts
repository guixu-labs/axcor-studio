import { createServer } from 'node:http';
import { once } from 'node:events';
import { test, expect } from '@playwright/test';
import { launchWorkbench, workbenchPage } from './launch';

test('Agent opens settings, streams replies and tool progress, recovers from interruption and stops', async () => {
  let scenario = 'normal';
  let release = () => {};
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: unknown, finish_reason: string | null = null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
    if (scenario === 'duplicate') {
      send(
        {
          tool_calls: [0, 1].map(index => ({
            index,
            id: 'same',
            function: { name: 'describe_workspace', arguments: '{}' },
          })),
        },
        'tool_calls',
      );
      res.end('data: [DONE]\n\n');
      return;
    }
    if (scenario === 'interrupt') {
      send({ content: '断开' });
      res.end();
      return;
    }
    if (scenario === 'hang') {
      send({ content: '等待中' });
      return;
    }
    if (last.role === 'tool' && last.tool_call_id === 'abc' && last.content.includes('local')) {
      send({ content: '正在' });
      await new Promise<void>(resolve => {
        release = resolve;
      });
      send({ content: '本地工作' }, 'stop');
    } else {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'abc',
            function: { name: input.tool_choice ? 'ping' : 'describe_workspace', arguments: '{' },
          },
        ],
      });
      send({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }, 'tool_calls');
    }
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
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Agent').click({ timeout: 4000 });
    await button('配置模型').click();
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();
    async function ask() {
      await page.getByLabel('询问 Agent').fill('哪里？');
      await button('发送').click();
    }
    await ask();
    await expect(page.getByRole('log')).toContainText('describe_workspace');
    await expect(page.getByRole('log')).toContainText('正在');
    release();
    await expect(page.getByRole('log')).toContainText('正在本地工作');
    await expect(page.getByText('已完成', { exact: true })).toBeVisible();
    scenario = 'interrupt';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('中断');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    scenario = 'duplicate';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('重复');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    scenario = 'hang';
    await ask();
    await expect(page.getByRole('log')).toContainText('等待中');
    await button('停止').click();
    await expect(page.getByText('已取消', { exact: true })).toBeVisible();
  } finally {
    release();
    server.close();
    await app.close();
  }
});
