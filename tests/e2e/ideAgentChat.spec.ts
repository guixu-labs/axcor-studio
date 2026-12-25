import { writeFile } from 'node:fs/promises';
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
  const newer = { ...run, run_id: 'build-2', created_at: '2026-12-02T00:00:00Z' };
  const outside = { ...run, run_id: 'other', work_dir: workspace + '-other' };
  let scenario = 'startup';
  let release = () => {};
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      if (scenario === 'offline' && req.url === '/api/v1/runs') {
        res.writeHead(503).end();
        return;
      }
      const data =
        req.url === '/api/v1/runs'
          ? { runs: scenario === 'normal' ? [run, newer, outside] : [newer, outside] }
          : req.url === '/api/v1/runs/other'
            ? { run: outside, sessions: [] }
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
    if (scenario === 'second' || scenario === 'foreign' || scenario === 'ambiguous') {
      const run_id = scenario === 'second' ? '#2' : scenario === 'foreign' ? 'other' : '?';
      if (last.role === 'tool') send({ content: '查询结束' }, 'stop');
      else
        send(
          {
            tool_calls: [
              {
                index: 0,
                id: scenario,
                function: { name: 'get_workflow_run', arguments: JSON.stringify({ run_id }) },
              },
            ],
          },
          'tool_calls',
        );
      res.end('data: [DONE]\n\n');
      return;
    }
    if (scenario === 'offline' && last.role === 'tool') {
      send({ content: '请求失败' }, 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (scenario === 'unknown') {
      if (last.role === 'tool') send({ content: 'finished' }, 'stop');
      else
        send(
          { tool_calls: [{ index: 0, id: 'missing', function: { name: 'missing', arguments: '{}' } }] },
          'tool_calls',
        );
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
    if (scenario === 'markdown') {
      const response = '| 项目 | 内容 |\n|---|---|\n| **运行 ID** | `abcd` |\n\n如需再次运行，请查看配置。';
      for (const content of response) send({ content });
      send({ content: '\n\n<img src="https://invalid.example/test" onerror="alert(1)">' }, 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (scenario === 'length' || scenario === 'early-stop') {
      send({ content: '如果需要再次运行，' }, scenario === 'length' ? 'length' : 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (scenario === 'continue') {
      const prior = input.messages.at(-2).content;
      send({ content: prior === '如果需要再次运行，' ? '请打开运行配置。' : '丢失了上文' }, 'stop');
      res.end('data: [DONE]\n\n');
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
    const bar = page.getByRole('textbox', { name: 'Magic Bar' });
    await expect(bar).toBeVisible();
    const magicBar = page.locator('.magic-bar');
    const centerOffset = () =>
      magicBar.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        return Math.abs(bounds.left + bounds.width / 2 - window.innerWidth / 2);
      });
    await expect.poll(centerOffset).toBeLessThan(1);
    const actionBounds = await magicBar.locator('kbd').boundingBox();
    expect(actionBounds).not.toBeNull();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(bar).toBeFocused();
    await bar.fill('第二个现在怎么样？');
    expect(await button('发送给 Agent').boundingBox()).toEqual(actionBounds);
    await bar.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await bar.press('Enter');
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();
    async function ask(question = '最近有哪些运行？') {
      await page.getByLabel('询问 Agent').fill(question);
      await button('发送').click();
    }
    await expect(bar).toHaveValue('第二个现在怎么样？');
    await button('Agent').click();
    await button('Agent 协作').click();
    await expect(page.getByRole('region', { name: 'Agent 协作' })).toContainText('请先打开工作流文件。');
    await page.getByRole('region', { name: 'Agent 协作' }).getByRole('button', { name: '关闭' }).click();
    scenario = 'normal';
    const input = page.getByLabel('询问 Agent');
    await button('最近有哪些运行？').click();
    await expect(input).toHaveValue('最近有哪些运行？');
    await input.press('Shift+Enter');
    await expect(input).toHaveValue('最近有哪些运行？\n');
    await button('收起 Agent').click();
    await expect(input).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+l');
    await expect(input).toBeFocused();
    const grip = page.locator('.agent-dock [role=separator]');
    const bounds = (await grip.boundingBox())!;
    await page.mouse.move(bounds.x + 2, bounds.y + 40);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 110, bounds.y + 40);
    await page.mouse.up();
    await expect(page.locator('.agent-sidebar')).toHaveCSS('width', '320px');
    await expect(input).toHaveValue('最近有哪些运行？\n');
    await input.press('Enter');
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('最近运行');
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('正在');
    await button('收起 Agent').click();
    await bar.press('Enter');
    await expect(button('查看进度')).toBeVisible();
    expect(await button('查看进度').boundingBox()).toEqual(actionBounds);
    expect(await centerOffset()).toBeLessThan(1);
    await expect(input).toBeVisible();
    await expect(bar).toHaveValue('第二个现在怎么样？');
    release();
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('正在本地工作');
    await expect(page.locator('.agent-sidebar').getByText('已完成', { exact: true })).toBeVisible();
    const log = page.getByRole('log', { name: 'Agent' });
    await expect(log).not.toContainText('other');
    await expect(log.locator('time[datetime="2026-12-01T00:00:00Z"]').first()).toBeVisible();
    scenario = 'second';
    run.status = 'completed';
    await input.fill('侧栏草稿');
    await button('收起 Agent').click();
    await bar.press('Enter');
    await expect(bar).toHaveValue('');
    await expect(input).toHaveValue('侧栏草稿');
    await expect(log.getByText('第二个现在怎么样？', { exact: true })).toHaveCount(1);
    await expect(log).toContainText('查询结束');
    await log.getByRole('button', { name: /Build.*build-1.*已完成/ }).click({ timeout: 4000 });
    await expect(page.locator('.run-detail')).toContainText('build-1');
    await expect(button('发送')).toBeVisible();
    scenario = 'foreign';
    await ask('查询 other');
    await expect(log).toContainText('当前工作空间未找到该运行');
    await expect(log.getByRole('button', { name: /other/ })).toHaveCount(0);
    await expect(button('发送')).toBeVisible();
    scenario = 'ambiguous';
    await ask('那个 Build 呢？');
    await expect(log).toContainText('请选择运行序号或提供运行 ID');
    await expect(button('发送')).toBeVisible();
    scenario = 'offline';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('Axcor 连接');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    await expect(log).toContainText('请求失败');
    scenario = 'unknown';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('未知工具');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    await expect(page.locator('.agent-sidebar [role=status]')).toHaveText('失败');
    scenario = 'interrupt';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('中断');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    scenario = 'duplicate';
    await ask();
    await expect(page.locator('#workbench-error-message')).toContainText('重复');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    scenario = 'markdown';
    await ask('展示表格');
    await expect(log.locator('table strong')).toHaveText('运行 ID');
    await expect(log.locator('td code')).toHaveText('abcd');
    await expect(log).toContainText('如需再次运行，请查看配置。');
    await expect(button('发送')).toBeVisible();
    await expect(log.locator('img')).toHaveCount(0);
    scenario = 'early-stop';
    await ask('提前停止');
    await expect(button('继续回答')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    scenario = 'length';
    await ask('说明运行方式');
    await expect(page.locator('#workbench-error-message')).toContainText('输出上限');
    await page.locator('.workbench-dialog[open] .workbench-dialog-actions button').click();
    await expect(log).toContainText('如果需要再次运行，');
    scenario = 'continue';
    await button('继续回答').click();
    await expect(log).toContainText('请打开运行配置。');
    await expect(button('发送')).toBeVisible();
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

test('invalid saved settings show a dismissible error', async () => {
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    const profile = await app.evaluate(({ app }) => app.getPath('userData'));
    await writeFile(profile + '/ide-agent.json', '{');
    const bar = page.getByLabel('Magic Bar');
    await bar.fill('检查运行状态');
    await bar.press('Enter');
    await expect(page.getByRole('dialog')).toContainText('无法安全读写配置');
    await page.getByRole('dialog').getByRole('button').click();
    await expect(bar).toHaveValue('检查运行状态');
    await bar.fill('');
    await page.getByRole('button', { name: 'Agent', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('无法安全读写配置');
    await page.getByRole('dialog').getByRole('button').click();
    await expect(page.getByRole('button', { name: '配置模型' })).toBeEnabled();
  } finally {
    await app.close();
  }
});
