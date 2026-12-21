import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { launchWorkbench, workbenchPage } from './launch';

test('Agent scopes active files, pending turns and follow-ups to the selected Git worktree', async () => {
  const folder = test.info().outputPath('project');
  await mkdir(folder, { recursive: true });
  const workspace = await realpath(folder);
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args]);
  git('init', '-b', 'main');
  for (const name of ['a.yaml', 'b.yaml']) await writeFile(workspace + '/' + name, 'private-source');
  git('add', '.');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Initial');
  git('branch', 'other');
  const requests: string[] = [];
  let release = () => {};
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
      requests.push(JSON.stringify(input.messages));
      if (input.messages.at(-1).content === 'wait') {
        send({ content: 'waiting' }, null);
        await new Promise<void>(resolve => {
          release = resolve;
        });
        send({ content: 'late' }, 'stop');
      } else send({ content: 'reply-' + requests.length }, 'stop');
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
    async function checkout(name: string) {
      await button('Git').click();
      await button('版本历史').click();
      await page.getByRole('radio', { name, exact: true }).check();
      await button('检出到编辑区').click();
      await expect(button('文件')).toHaveAttribute('aria-current', 'page');
    }
    await button('Agent').click();
    await expect(page.getByText('请在工作台打开工作流文件。')).toBeVisible();
    const agent = page.getByRole('complementary', { name: 'Axcor Agent' });
    const parameters = agent.getByRole('button', { name: '设置运行参数' });
    const draft = agent.getByRole('textbox', { name: '询问 Agent' });
    await expect(parameters).toHaveCount(0);
    await draft.fill('draft before configuration');
    await button('配置模型').click();
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();
    await expect(draft).toHaveValue('draft before configuration');
    await expect(log).toContainText('打开 YAML 文件');
    expect(requests).toHaveLength(0);
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await button('a.yaml').click();
    await expect(parameters).toBeEnabled();
    await expect(log).toContainText('确认后才会在本地隔离运行');
    await expect(log).not.toContainText('打开 YAML 文件');
    await button('关闭 a.yaml').click();
    await expect(parameters).toHaveCount(0);
    await expect(log).toContainText('打开 YAML 文件');
    for (const name of ['a.yaml', 'b.yaml']) {
      await button(name).click();
      await expect(page.getByText('工作流 · ' + name, { exact: true })).toBeVisible();
      await expect(parameters).toBeEnabled();
      if (name === 'b.yaml') {
        await button('Agent 设置').click();
        await page.locator('.modal-close').click();
        await expect(log).toContainText('reply-1');
      }
      await ask(name === 'a.yaml' ? 'question-A' : 'wait');
      await expect(log).toContainText(name === 'a.yaml' ? 'reply-1' : 'waiting');
      expect(requests.at(-1)).toContain(name);
      expect(requests.at(-1)).not.toContain('private-source');
    }
    await checkout('other');
    release();
    await expect(log).not.toContainText('question-A');
    await ask('question-B');
    await expect(log).toContainText('reply-3');
    expect(requests[2]).not.toMatch(/question-A|waiting|late/);
    await checkout('main');
    await expect(log).toContainText('reply-1');
    await expect(log).not.toContainText('late');
    await ask('again');
    await expect(log).toContainText('reply-4');
    expect(requests[3]).toContain('question-A');
    expect(requests[3]).not.toMatch(/question-B|waiting|late/);
  } finally {
    release();
    server.close();
    await app.close();
  }
});
