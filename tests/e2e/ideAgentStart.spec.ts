import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { launchWorkbench, workbenchPage } from './launch';

test('Studio starts a workflow, reopens it after cleanup and retains interrupted and late receipts', async () => {
  const folder = test.info().outputPath('project');
  await mkdir(folder, { recursive: true });
  const workspace = await realpath(folder);
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args]);
  git('init', '-b', 'main');
  for (const name of ['a.yaml', 'b.yaml']) await writeFile(workspace + '/' + name, 'private-source');
  const graph = 'workflow: smoke\nnodes: [{ id: verify, task_type: bash, command: echo ok, prompt_file: note.md }]';
  await writeFile(workspace + '/note.md', 'review sample\napi_key=do-not-share');
  await writeFile(workspace + '/b.yaml', graph + '\nwork_dir: /other');
  git('add', '.');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Initial');
  git('branch', 'other');
  const posts: { work_dir: string; program_path: string }[] = [];
  let details = false;
  let offline = false;
  let release!: () => void;
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    if (req.url?.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/v1/runs' && req.method === 'POST') {
        posts.push(JSON.parse(body));
        if (posts.length === 3) {
          await hold;
          return res.end(JSON.stringify({ run_id: 'late-44' }));
        }
        if (posts.length === 2) return res.destroy();
        return res.end(JSON.stringify({ run_id: 'accepted-44' }));
      }
      const runs = posts.map((post, index) => ({
        run_id: ['accepted-44', 'lost-44', 'late-44'][index],
        status: 'completed',
        kind: 'workflow',
        created_at: '2026-01-01T00:00:00Z',
        work_dir: post.work_dir,
        program_ref: post.program_path,
      }));
      if (offline && req.url === '/api/v1/runs') return res.writeHead(503).end();
      if (req.url === '/api/v1/runs') return res.end(JSON.stringify({ runs }));
      if (req.url === '/api/v1/auth/status')
        return res.end(
          JSON.stringify({
            providers: [
              { index: 7, runtime: 'opencode', model: 'graph-demo', status: 'active', is_active: true },
              { index: 1, runtime: 'claude_sdk', model: 'session-demo', status: 'unused' },
            ],
          }),
        );
      if (req.url === '/api/v1/sessions') return res.end('[]');
      const run = runs.find(item => req.url === '/api/v1/runs/' + item.run_id);
      if (details && run) return res.end(JSON.stringify({ run, sessions: [] }));
      return res.writeHead(503).end();
    }
    const input = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: unknown, finish_reason: string | null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
    if (input.tool_choice) {
      send({ tool_calls: [{ index: 0, id: 'abc', function: { name: 'ping', arguments: '{}' } }] }, 'tool_calls');
    } else {
      const last = input.messages.at(-1);
      if (last.role === 'user' && last.content === 'read related') {
        send(
          { tool_calls: [{ index: 0, id: 'refs', function: { name: 'get_current_workflow', arguments: '{}' } }] },
          'tool_calls',
        );
      } else if (
        last.tool_call_id === 'refs' &&
        last.content.includes('note.md') &&
        !body.includes('review sample')
      ) {
        const args = { path: 'note.md', start_line: '1' };
        send(
          {
            tool_calls: [
              { index: 0, id: 'excerpt', function: { name: 'read_workspace_file', arguments: JSON.stringify(args) } },
            ],
          },
          'tool_calls',
        );
      } else if (last.tool_call_id === 'excerpt') {
        const ok = !body.includes('do-not-share');
        const declined = last.content === 'declined' && !body.includes('review sample');
        send(
          {
            content:
              ok && declined ? '拒绝成功' : ok && last.content.includes('review sample') ? '已收到片段' : '内容错误',
          },
          'stop',
        );
      } else if (last.role === 'user' && last.content === 'patch draft') {
        const changes = JSON.stringify([{ op: 'update', id: 'verify', fields: { command: 'echo revised' } }]);
        send(
          {
            tool_calls: [
              {
                index: 0,
                id: 'patch',
                function: { name: 'propose_workflow_patch', arguments: JSON.stringify({ changes }) },
              },
            ],
          },
          'tool_calls',
        );
      } else if (last.tool_call_id === 'patch') {
        send({ content: body.includes('echo ok') ? 'source leaked' : 'preview prepared' }, 'stop');
      } else if (last.role === 'user' && last.content === 'inspect draft') {
        send(
          {
            tool_calls: ['get_current_workflow', 'validate_workflow'].map((name, index) => ({
              index,
              id: name,
              function: { name, arguments: '{}' },
            })),
          },
          'tool_calls',
        );
      } else if (last.tool_call_id === 'validate_workflow') {
        const summary = input.messages.at(-2).content;
        const ok =
          summary.includes('verify') && !body.includes('echo ok') && JSON.parse(last.content).errorCount === 0;
        send({ content: ok ? '草稿检查成功' : '草稿检查失败' }, 'stop');
      } else if (last.role === 'user') {
        const name =
          last.content === '最近有哪些运行？'
            ? 'list_workflow_runs'
            : last.content === '第一条现在怎么样？'
              ? 'get_workflow_run'
              : 'start_current_workflow';
        const args = name === 'get_workflow_run' ? { run_id: '#1' } : {};
        send(
          { tool_calls: [{ index: 0, id: name, function: { name, arguments: JSON.stringify(args) } }] },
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
    executionUrl: 'http://127.0.0.1:' + address.port,
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.setSize(1280, 800)));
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

    await page.getByRole('button', { name: '文件', exact: true }).click();
    await button('a.yaml').click();
    await expect(button('运行我正在编辑的工作流')).toBeVisible();
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(graph);
    await ask('inspect draft');
    await expect(log).toContainText('草稿检查成功');
    await expect(log).toContainText('工作流结构');
    await expect(log).toContainText('工作流检查');
    await ask('read related');
    await expect(log.locator('pre')).toContainText('review sample');
    await expect(log).not.toContainText('do-not-share');
    await button('拒绝').click();
    await expect(log).toContainText('拒绝成功');
    await ask('read related');
    await button('发送片段').click();
    await expect(log).toContainText('已收到片段');
    await ask('patch draft');
    await expect(log).toContainText('preview prepared');
    await expect(log.getByLabel('YAML 差异')).toContainText('echo revised');
    await button('放弃修改').click();
    const code = page.locator('.monaco-editor .view-lines');
    await expect(code).not.toContainText('revised');
    await ask('patch draft');
    await expect(button('应用到草稿')).toBeVisible();
    await page.locator('.monaco-editor').click();
    await page.keyboard.insertText('x');
    await expect(button('应用到草稿')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(code).toContainText('verify');
    await ask('patch draft');
    await button('应用到草稿').click();
    await expect(code).toContainText('revised');
    expect(git('diff', '--name-only').toString()).toBe('');
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(code).not.toContainText('revised');
    await ask('run with unsaved changes');
    await expect(page.getByRole('dialog')).toContainText('请先保存');
    await page.getByRole('dialog').getByRole('button').click();
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => git('diff', '--name-only').toString().trim()).toBe('a.yaml');
    await ask('run with uncommitted changes');
    await expect(page.getByRole('dialog')).toContainText('Git stash');
    await page.getByRole('dialog').getByRole('button', { name: '打开变更' }).click();
    await expect(button('变更')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.version-changes')).toContainText('a.yaml');
    await button('文件').click();
    expect(posts).toHaveLength(0);
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '-am', 'Save workflow');
    await ask('run');
    await expect(log).toContainText(git('rev-parse', 'HEAD').toString().trim());
    await button('拒绝').click();
    await expect(log).toContainText('已拒绝');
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
    expect(posts).toHaveLength(0);
    await button('b.yaml').click();
    await ask('start invalid work directory');
    await expect(button('确认启动')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toContainText('work_dir');
    await page.getByRole('dialog').getByRole('button').click();
    expect(posts).toHaveLength(0);
    expect(git('worktree', 'list').toString()).not.toContain('axcor-run-evidence');
    await button('a.yaml').click();
    offline = true;
    await ask('start while offline');
    await button('确认启动').click();
    await expect(page.getByRole('dialog')).toContainText('Axcor 连接');
    await page.getByRole('dialog').getByRole('button').click();
    expect(posts).toHaveLength(0);
    expect(git('worktree', 'list').toString()).not.toContain('axcor-run-evidence');
    offline = false;
    await ask('change settings');
    await button('修改配置').click();
    await expect(page.getByRole('tab', { name: '运行配置' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: '运行配置' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'a.yaml' })).toBeVisible();
    await expect(button('确认启动')).toHaveCount(0);
    await expect(page.getByLabel('询问 Agent')).toHaveValue('change settings');
    await expect(button('发送')).toBeVisible();
    expect(posts).toHaveLength(0);
    await page.getByLabel('运行名称', { exact: true }).fill('review-demo');
    await page.getByLabel('询问 Agent').fill('');
    await page.getByRole('radio', { name: '隔离工作区运行' }).check();
    await expect(page.getByRole('textbox', { name: /验收测试命令/ })).toHaveCount(0);
    await page.getByLabel('Agent 运行时', { exact: true }).selectOption('opencode');
    await page.getByLabel('模型', { exact: true }).selectOption('graph-demo');
    await page.getByRole('tab', { name: 'Workflow Controller Session', exact: true }).click();
    await button('收起 Agent').click();
    await page.getByLabel('Magic Bar').fill('start now');
    await button('发送给 Agent').click();
    await expect(button('查看确认')).toBeVisible();
    expect(posts).toHaveLength(0);
    await expect(log).toContainText('graph-demo');
    await expect(log.locator('.start-review')).toContainText('review-demo');
    await expect(log.locator('.agent-params > div').filter({ hasText: '供应商索引' })).toContainText('7');
    const approved = git('rev-parse', 'HEAD').toString().trim();
    await expect(log).not.toContainText('验收命令');
    await expect(log).toContainText(approved);
    await expect(button('确认启动')).toBeInViewport({ ratio: 1 });
    await expect(button('拒绝')).toBeInViewport({ ratio: 1 });
    await button('确认启动').dblclick();
    await expect(log.getByRole('button', { name: /accepted-44/ })).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(posts[0].work_dir).not.toBe(workspace);
    expect(posts[0].program_path).toBe(posts[0].work_dir + '/a.yaml');
    expect(execFileSync('git', ['-C', posts[0].work_dir, 'rev-parse', 'HEAD'])).toEqual(git('rev-parse', 'HEAD'));
    details = true;
    await expect.poll(() => git('worktree', 'list').toString()).not.toContain('axcor-run-evidence');
    await ask('最近有哪些运行？');
    const completed = log.getByRole('button', { name: /accepted-44.*已完成/ });
    await expect(completed).toHaveCount(1);
    await ask('第一条现在怎么样？');
    await expect(completed).toHaveCount(2);
    await completed.last().click();
    await expect(page.locator('.run-detail')).toContainText('accepted-44');
    await expect(page.getByRole('button', { name: '查看实验', exact: true })).toBeVisible();
    expect(posts).toHaveLength(1);
    await button('文件').click();
    await button('a.yaml').click();
    await ask('start with interrupted response');
    await button('确认启动').click();
    await expect(log.getByRole('button', { name: /已受理.*lost-44/ })).toBeVisible();
    await expect(log.getByRole('button', { name: /核对运行列表/ })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => git('worktree', 'list').toString()).not.toContain('axcor-run-evidence');
    expect(posts).toHaveLength(2);
    async function checkout(name: string) {
      await button('版本').click();
      await button('版本历史').click();
      await page.getByRole('radio', { name, exact: true }).check();
      await button('检出到编辑区').click();
      await expect(button('文件')).toHaveAttribute('aria-current', 'page');
    }
    await ask('late receipt');
    await button('确认启动').click();
    await expect.poll(() => posts.length).toBe(3);
    await checkout('other');
    release();
    await expect.poll(() => git('worktree', 'list').toString()).not.toContain('axcor-run-evidence');
    await expect(log).not.toContainText('late-44');
    await checkout('main');
    await expect(log.getByRole('button', { name: /late-44/ })).toBeVisible();
    expect(posts).toHaveLength(3);
  } finally {
    release();
    server.close();
    await app.close();
  }
});
