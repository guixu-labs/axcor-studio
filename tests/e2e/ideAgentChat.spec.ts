import { createServer } from 'node:http';
import { once } from 'node:events';
import { test, expect } from '@playwright/test';
import { launchWorkbench, workbenchPage } from './launch';

test('Agent opens settings, streams replies and tool progress, recovers from interruption and stops', async () => {
  const workspace = process.cwd();
  const run = {
    run_id: 'build-1',
    kind: 'workflow',
    label: 'Build',
    status: 'running',
    created_at: '2026-12-01T00:00:00Z',
    work_dir: workspace,
  };
  let scenario = 'normal';
  let release = () => {};
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      if (scenario === 'offline' && req.url === '/api/v1/runs') {
        res.writeHead(503).end();
        return;
      }
      const data =
        req.url === '/api/v1/runs'
          ? { runs: [run, { ...run, run_id: 'other', work_dir: workspace + '-other' }] }
          : req.url === '/api/v1/runs/build-1'
            ? { run, sessions: [] }
            : req.url?.includes('events')
              ? { events: [], next_cursor: 0 }
              : [];
      res.end(JSON.stringify(data));
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: unknown, finish_reason: string | null = null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
    if (scenario === 'offline' && last.role === 'tool') {
      send({ content: '请求失败' }, 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (scenario === 'duplicate') {
      send(
        {
          tool_calls: [0, 1].map(index => ({
            index,
            id: 'same',
            function: { name: 'list_workflow_runs', arguments: '{}' },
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
    if (last.role === 'tool' && last.tool_call_id === 'abc' && last.content.includes('build-1')) {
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
            function: { name: input.tool_choice ? 'ping' : 'list_workflow_runs', arguments: '{' },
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
    workspace,
    executionUrl: 'http://127.0.0.1:' + address.port,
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
      await page.getByLabel('询问 Agent').fill('最近有哪些运行？');
      await button('发送').click();
    }
    await ask();
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('list_workflow_runs');
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('正在');
    release();
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('正在本地工作');
    await expect(page.getByText('已完成', { exact: true })).toBeVisible();
    const log = page.getByRole('log', { name: 'Agent' });
    await expect(log).not.toContainText('other');
    await expect(log).toContainText('2026-12-01T00:00:00Z');
    await log.getByRole('button', { name: /Build.*build-1.*running/ }).click();
    await expect(page.locator('.run-detail')).toContainText('build-1');
    scenario = 'offline';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('Axcor 连接');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    await expect(log).toContainText('请求失败');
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
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('等待中');
    await page.getByRole('complementary').getByRole('button', { name: '停止', exact: true }).click();
    await expect(page.getByText('已取消', { exact: true })).toBeVisible();
  } finally {
    release();
    server.close();
    await app.close();
  }
});
