import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { launchWorkbench, workbenchPage } from './launch';

test('Studio reviews the active workflow and expires approval when HEAD changes', async () => {
  const folder = test.info().outputPath('project');
  await mkdir(folder, { recursive: true });
  const workspace = await realpath(folder);
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args]);
  git('init', '-b', 'main');
  for (const name of ['a.yaml', 'b.yaml']) await writeFile(workspace + '/' + name, 'private-source');
  git('add', '.');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Initial');
  git('branch', 'other');
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: unknown, finish_reason: string | null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
    if (input.tool_choice) {
      send({ tool_calls: [{ index: 0, id: 'abc', function: { name: 'ping', arguments: '{}' } }] }, 'tool_calls');
    } else {
      if (input.messages.at(-1).role === 'user') {
        send(
          { tool_calls: [{ index: 0, id: 'start', function: { name: 'start_current_workflow', arguments: '{}' } }] },
          'tool_calls',
        );
      } else send({ content: 'finished' }, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const app = await launchWorkbench({
    workspace,
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const log = page.getByRole('log', { name: 'Agent' });
    async function ask(prompt: string) {
      await page.getByLabel('询问 Agent').fill(prompt);
      await button('发送').click();
    }
    await button('Agent').click();
    await expect(page.getByText('请在工作台打开工作流文件。')).toBeVisible();
    await button('配置模型').click();
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();

    await button('工作台').click();
    await button('a.yaml').click();
    await button('Agent').click();
    await ask('run');
    await expect(log).toContainText(git('rev-parse', 'HEAD').toString().trim());
    await button('拒绝').click();
    await expect(log).toContainText('declined');
    await ask('run again');
    await expect(button('确认启动')).toBeVisible();
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'new');
    await button('确认启动').click();
    await expect(page.getByRole('dialog')).toContainText('启动确认已失效');
    await expect(button('确认启动')).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button').click();
    await ask('review new version');
    await expect(button('确认启动')).toBeVisible();
    await button('停止').click();
    await expect(button('确认启动')).toHaveCount(0);
    await expect(button('发送')).toBeVisible();
  } finally {
    server.close();
    await app.close();
  }
});
