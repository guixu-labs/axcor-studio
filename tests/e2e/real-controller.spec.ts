import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { confirmRun, expectEvidenceCleanup, launchWorkbench, workbenchPage } from './launch';

const bin = path.resolve('.runtime/controller/bin');
const command = path.join(bin, 'workflow-controller');
const host = '127.0.0.1';

async function reserve(port = 0) {
  const server = createServer((_req, res) => res.writeHead(409).end('reserved'));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

async function launch(home: string, name: string, port: number, hook: number, env: NodeJS.ProcessEnv = {}) {
  const profile = path.join(home, name);
  const workspace = path.join(home, 'workspace');
  await mkdir(workspace, { recursive: true });
  return launchWorkbench({
    workspace,
    args: ['--no-sandbox', `--user-data-dir=${profile}`],
    executionUrl: `http://${host}:${port}`,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local/share'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      WORKFLOW_CONTROLLER_SETTINGS_DIR: path.join(home, 'settings'),
      AXCOR_STUDIO_USER_DATA: profile,
      AXCOR_STUDIO_CONTROLLER_PORT: String(port),
      AXCOR_STUDIO_CONTROLLER_HOOK_PORT: String(hook),
      PATH: [bin, process.env.PATH].join(path.delimiter),
      ...env,
    },
  });
}

test.beforeEach(async () => {
  test.setTimeout(90_000);
  test.skip(!process.env.CI && !existsSync(command), 'Run bash scripts/prepare-runtime.sh --service-tests first');
  expect(existsSync(command), 'CI requires the real workflow-controller executable').toBe(true);
});

async function freePorts() {
  const api = await reserve();
  const hook = await reserve();
  await Promise.all([api.close(), hook.close()]);
  return { api: api.port, hook: hook.port };
}

test('real Controller loads Graph, survives reuse and releases both ports when the owner exits', async () => {
  const home = test.info().outputPath('home');
  await mkdir(home, { recursive: true });
  const { api, hook } = await freePorts();
  const url = `http://${host}:${api}/api/v1`;
  const workspace = path.join(home, 'workspace');
  await mkdir(workspace);
  await writeFile(
    path.join(workspace, 'workflow.yaml'),
    [
      'workflow: real-controller',
      'nodes:',
      '  - id: smoke',
      '    task_type: bash',
      '    command: echo graph-ok > result.txt',
      '    depends_on: []',
    ].join('\n'),
  );
  const owner = await launch(home, 'owner', api, hook);
  try {
    const page = await workbenchPage(owner);
    expect(await page.evaluate(() => window.executionBackend.listRuns())).toEqual([]);
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    const version = execFileSync(command, ['--version'], {
      encoding: 'utf8',
      cwd: home,
      env: { ...process.env, HOME: home },
    });
    expect(version.trim()).toBe(
      'workflow-controller, version ' + pkg.runtimeDependencies.axcor['workflow-controller-kernel'],
    );
    const plugins = await (await fetch(url + '/plugins')).json();
    expect(plugins.plugins).toContainEqual(
      expect.objectContaining({
        name: 'graph',
        enabled: true,
        version: pkg.runtimeDependencies.axcor['workflow-controller-plugin-graph'],
        run_panels: expect.arrayContaining([
          expect.objectContaining({ format: 'graph-yaml@1', component: 'graph.RunDagPanel' }),
        ]),
      }),
    );
    expect(plugins.plugins).toContainEqual(expect.objectContaining({ name: 'breather', enabled: false }));
    expect(plugins.plugins).toContainEqual(
      expect.objectContaining({
        name: 'agent_traceback',
        enabled: false,
        version: pkg.runtimeDependencies.axcor['workflow-controller-plugin-agent-traceback'],
      }),
    );
    await page.evaluate(() => window.executionBackend.changeHandoff('probe', 'enable'));
    const state = await fetch(`http://${host}:${api}/api/breather/state?session_id=probe`);
    expect(state.ok).toBe(true);
    expect(await state.json()).toMatchObject({ pending: false, finalizing: false, force_pending: false });
    await page.evaluate(() => window.executionBackend.changeHandoff('probe', 'disable'));
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page
      .locator('.file-list')
      .getByRole('button', { name: /workflow\.yaml/ })
      .click();
    await expect(page.getByRole('heading', { name: 'workflow.yaml', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await page.getByRole('tab', { name: '图模式', exact: true }).click();
    await page.getByLabel('运行名称').fill('real-controller');
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(page);
    await expect
      .poll(() => page.evaluate(() => window.executionBackend.listRuns()), { timeout: 20000 })
      .toEqual([expect.objectContaining({ status: 'completed' })]);
    expect(await readFile(path.join(workspace, 'result.txt'), 'utf8')).toBe('graph-ok\n');
    const [run] = await page.evaluate(() => window.executionBackend.listRuns());
    const guest = await launch(home, 'guest', api, hook);
    try {
      const reused = await workbenchPage(guest);
      expect(await reused.evaluate(() => window.executionBackend.listRuns())).toEqual([
        expect.objectContaining({ id: run.id, status: 'completed' }),
      ]);
    } finally {
      await guest.close();
    }
    expect(await (await fetch(url + '/health')).json()).toMatchObject({ ok: true, orchestrator: 'running' });
    expect((await fetch(`http://${host}:${hook}/hooks/session-start`)).status).toBe(405);
  } finally {
    await owner.close();
  }
  for (const port of [api, hook]) await (await reserve(port)).close();
});

for (const conflict of ['API', 'Hook']) {
  test(`real Controller reports a busy ${conflict} port and recovers on retry`, async () => {
    const home = test.info().outputPath('home');
    await mkdir(home, { recursive: true });
    const api = await reserve();
    const hook = await reserve();
    const blocker = conflict === 'API' ? api : hook;
    await (conflict === 'API' ? hook : api).close();
    try {
      const app = await launch(home, 'retry', api.port, hook.port);
      try {
        const startup = await app.firstWindow();
        await startup.getByRole('button', { name: '打开本地工作区' }).click();
        const row = startup.locator('.startup-services li', { hasText: 'Workflow Controller' });
        await expect(row).toHaveAttribute('data-phase', 'failed', { timeout: 30_000 });
        await expect(row.locator('small')).toContainText(String(blocker.port));
        expect(await (await fetch(`http://${host}:${blocker.port}`)).text()).toBe('reserved');
        await blocker.close();
        await row.getByRole('button', { name: '重试 Workflow Controller' }).click();
        const page = await workbenchPage(app, false);
        expect(await page.evaluate(() => window.executionBackend.listRuns())).toEqual([]);
      } finally {
        await app.close();
      }
    } finally {
      await blocker.close();
    }
  });
}

test('a second Controller in the same directory fails safely and can retry after the owner exits', async () => {
  const home = test.info().outputPath('home');
  const first = await freePorts();
  const owner = await launch(home, 'owner', first.api, first.hook);
  let closed = false;
  try {
    await workbenchPage(owner);
    const second = await freePorts();
    const guest = await launch(home, 'conflict', second.api, second.hook);
    try {
      const startup = await guest.firstWindow();
      await startup.getByRole('button', { name: '打开本地工作区' }).click();
      const row = startup.locator('.startup-services li', { hasText: 'Workflow Controller' });
      await expect(row).toHaveAttribute('data-phase', 'failed', { timeout: 30000 });
      await expect(row.locator('small')).toContainText(/已有 controller 实例|InstanceAlreadyRunningError/);
      expect(await (await fetch(`http://${host}:${first.api}/api/v1/health`)).json()).toMatchObject({ ok: true });
      await owner.close();
      closed = true;
      await row.getByRole('button', { name: '重试 Workflow Controller' }).click();
      const page = await workbenchPage(guest, false);
      expect(await page.evaluate(() => window.executionBackend.listRuns())).toEqual([]);
    } finally {
      await guest.close();
    }
  } finally {
    if (!closed) await owner.close();
  }
});

test('a home sample waits for confirmation and opens its real Controller run from the library', async () => {
  const home = test.info().outputPath('sample-home');
  const { api, hook } = await freePorts();
  const app = await launch(home, 'owner', api, hook);
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByRole('button', { name: /创建示例工作流/ }).click();
    await button('创建并编辑').click();
    await button('运行配置 · verify.workflow.yaml').click();
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await button('核对运行配置').click();
    expect(await page.evaluate(() => window.executionBackend.listRuns())).toEqual([]);
    await button('确认启动').click();
    await expect
      .poll(() => page.evaluate(() => window.executionBackend.listRuns()), { timeout: 20000 })
      .toEqual([expect.objectContaining({ status: 'completed' })]);
    await button('工作流').click();
    const lib = page.locator('.wl-library');
    await lib.getByLabel('搜索工作流').fill('verify');
    const state = lib.locator('.wl-state');
    await expect(state).toContainText('已完成', { timeout: 10000 });
    await state.click();
    await page.getByRole('button', { name: /返回工作流/ }).click();
    await expect(lib.getByLabel('搜索工作流')).toHaveValue('verify');
    await expect(state).toBeFocused();
    await button('首页').click();
    await page.locator('.home-resume').click();
    await page.getByRole('button', { name: /返回首页/ }).click();
    await expect(page.locator('.home-resume')).toBeFocused();
  } finally {
    await app.close();
  }
});

test('Agent verifies a node with its upstream inputs in an isolated real Graph run', async () => {
  const home = test.info().outputPath('home');
  const workspace = path.join(home, 'workspace');
  await mkdir(workspace, { recursive: true });
  const source = `workflow: smoke
nodes:
  - id: prepare
    task_type: bash
    command: echo ready > input.txt
  - id: verify
    task_type: bash
    command: grep ready input.txt
    depends_on: [prepare]
  - id: publish
    task_type: bash
    command: exit 1
    depends_on: [verify]
`;
  await writeFile(path.join(workspace, 'test.yaml'), source);
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' }).trim();
  git('init');
  git('add', 'test.yaml');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.test', 'commit', '-m', 'test');
  const head = git('rev-parse', 'HEAD');
  const { api, hook } = await freePorts();
  const app = await launch(home, 'node', api, hook);
  let id = '';
  let modelRequests = 0;
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    modelRequests++;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    const name = input.tool_choice ? 'ping' : id ? 'verify_workflow_node' : 'rerun_workflow_node';
    const args = input.tool_choice ? {} : id ? { node_id: 'verify', run_id: id } : { node_id: 'verify' };
    const call = { index: 0, id: name, function: { name, arguments: JSON.stringify(args) } };
    const reply = last.role === 'tool';
    const delta = reply ? { content: 'done' } : { tool_calls: [call] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta, finish_reason: reply ? 'stop' : 'tool_calls' }] }) +
        '\n\ndata: [DONE]\n\n',
    );
  });
  try {
    await new Promise<void>(resolve => model.listen(0, host, resolve));
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('文件').click();
    await page
      .locator('.file-list')
      .getByRole('button', { name: /test\.yaml/ })
      .click();
    await button('Agent').click();
    await button('配置模型').click();
    await page
      .getByLabel('地址', { exact: true })
      .fill('http://127.0.0.1:' + (model.address() as AddressInfo).port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();
    await page.getByLabel('询问 Agent').fill('重跑 verify');
    await button('发送').click();
    const review = page.locator('.start-review');
    await expect(review).toContainText('prepare, verify');
    await expect(review).toContainText('排除节点数 1');
    expect(await page.evaluate(() => window.executionBackend.listRuns())).toEqual([]);
    await button('确认重跑').click();
    await expect(button('查看验证结果 · verify')).toBeVisible({ timeout: 15000 });
    const runs = () => page.evaluate(() => window.executionBackend.listRuns());
    await expect.poll(runs, { timeout: 20000 }).toEqual([expect.objectContaining({ status: 'completed' })]);
    id = (await runs())[0].id;
    const state = await page.evaluate(run => window.executionBackend.getRunGraph(run), id);
    expect(state.nodes.map(n => n.id).sort()).toEqual(['prepare', 'verify']);
    await expect(button('查看验证结果 · verify')).toBeEnabled();
    const requests = modelRequests;
    await button('查看验证结果 · verify').click();
    await expect(page.getByRole('log', { name: 'Agent' })).toContainText('验证通过 · verify');
    expect(modelRequests).toBe(requests);
    await page.getByLabel('询问 Agent').fill('再核对一次 verify 节点结果');
    await button('发送').click();
    await expect(page.getByRole('button', { name: /验证通过 · verify/ })).toHaveCount(2);
    expect(await runs()).toHaveLength(1);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('status', '--porcelain')).toBe('');
    expect(await readFile(path.join(workspace, 'test.yaml'), 'utf8')).toBe(source);
    await expectEvidenceCleanup(() => git('worktree', 'list'));
  } finally {
    model.close();
    await app.close();
  }
});

test('real Controller rolls back running and integrated Graph nodes', async () => {
  const home = test.info().outputPath('home');
  const workspace = path.join(home, 'workspace');
  await mkdir(workspace, { recursive: true });
  await copyFile('examples/rollback/workflow.yaml', path.join(workspace, 'workflow.yaml'));
  const { api, hook } = await freePorts();
  const owner = await launch(home, 'rollback', api, hook);
  try {
    const page = await workbenchPage(owner);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('文件').click();
    await page
      .locator('.file-list')
      .getByRole('button', { name: /workflow\.yaml/ })
      .click();
    await button('运行配置').click();
    await page.getByRole('tab', { name: '图模式', exact: true }).click();
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(page);
    await page.locator('.graph-node').filter({ hasText: 'prepare' }).click({ timeout: 15000 });
    await button('回滚节点').click({ timeout: 10000 });
    await button('确认回滚').click();
    await expect(page.getByText('回滚成功 · prepare')).toBeVisible({ timeout: 15000 });
    const [run] = await page.evaluate(() => window.executionBackend.listRuns());
    const generations = async () => {
      const url = `http://${host}:${api}/api/v1/runs/${run.id}/events?limit=200`;
      const { events } = await (await fetch(url)).json();
      return events
        .filter((event: { event_type: string }) => event.event_type === 'node_history')
        .map((event: { data: unknown }) => (typeof event.data === 'string' ? JSON.parse(event.data) : event.data));
    };
    await expect
      .poll(generations)
      .toContainEqual(expect.objectContaining({ node_id: 'prepare', status: 'running', gen: 1 }));
    await expect(page.locator('.graph-node').filter({ hasText: 'build' })).toContainText('已完成');
    await button('回滚节点').click();
    await page.getByRole('checkbox', { name: 'build' }).check();
    await page.screenshot({ path: test.info().outputPath('rollback.png'), scale: 'css' });
    await button('确认回滚').click();
    await expect(page.getByText('回滚成功 · prepare, build')).toBeVisible({ timeout: 15000 });
    await expect
      .poll(generations)
      .toContainEqual(expect.objectContaining({ node_id: 'build', status: 'passed', gen: 2 }));
    await page.evaluate(id => window.executionBackend.stopRun(id), run.id);
  } finally {
    await owner.close();
  }
});

test('Agent Traceback previews a snapshot and resumes a new native session in a separate directory', async () => {
  const home = test.info().outputPath('home');
  const workspace = path.join(home, 'workspace');
  await mkdir(path.join(home, 'bin'), { recursive: true });
  await writeFile(path.join(home, 'bin', 'claude'), await readFile('tests/fixtures/traceback-claude.py'), {
    mode: 0o700,
  });
  const { api, hook } = await freePorts();
  const url = `http://${host}:${api}/api`;
  await mkdir(workspace);
  await copyFile(
    'examples/session-rollback/workflow-controller.yaml',
    path.join(workspace, 'workflow-controller.yaml'),
  );
  await writeFile(path.join(workspace, 'marker.txt'), 'at-checkpoint');
  // Controller also probes the provider's HTTP reviewer when validating a CLI model.
  const provider = createServer((_, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'OK' }],
        stop_reason: 'end_turn',
      }),
    );
  });
  await new Promise<void>(resolve => provider.listen(0, host, resolve));
  const base_url = 'http://' + host + ':' + (provider.address() as AddressInfo).port;
  await mkdir(path.join(home, 'settings'));
  await writeFile(
    path.join(home, 'settings', 'settings.conf'),
    JSON.stringify({
      api_keys: [{ runtime: 'claude_cli', key: 'fixture', model: 'fixture-model', base_url }],
    }),
  );
  const app = await launch(home, 'owner', api, hook, {
    PATH: [path.join(home, 'bin'), bin, '/usr/bin', '/bin'].join(path.delimiter),
    TMPDIR: home,
  });
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('运行配置').click();
    await page.getByRole('tab', { name: '会话', exact: true }).click();
    await expect(page.getByLabel('Agent 运行时')).toHaveValue('claude_cli');
    await expect(page.getByLabel('提示词', { exact: true })).toHaveValue(/marker.txt/);
    await page.getByLabel('模型', { exact: true }).selectOption('fixture-model');
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await page.screenshot({ path: test.info().outputPath('traceback-config.png'), scale: 'css' });
    await button('配置会话回滚').click();
    const dialog = page.getByRole('dialog', { name: /会话回滚/ });
    await expect(dialog).toContainText('当前 Controller 的所有会话');
    await dialog.getByRole('button', { name: '启用插件' }).click();
    await expect(dialog).toContainText('已启用');
    await dialog.getByRole('button', { name: '关闭' }).click();

    await confirmRun(page);
    await expect(button('会话回滚')).toBeVisible();
    const [{ id }] = await page.evaluate(() => window.executionBackend.listRuns());
    const checkpoints = async () =>
      (await (await fetch(url + '/sessions/' + id + '/checkpoints')).json()).checkpoints;
    const dispatch = expect.objectContaining({ trigger: 'subagent_start', status: 'ok' });
    await expect.poll(checkpoints, { timeout: 15000 }).toEqual([dispatch]);
    await button('会话回滚').click();
    await expect(dialog).toContainText('只能预览');
    await expect(dialog.getByRole('button', { name: '确认回滚并启动新会话' })).toBeDisabled();
    await writeFile(path.join(home, 'finish'), '');
    await expect
      .poll(checkpoints, { timeout: 15000 })
      .toEqual([dispatch, expect.objectContaining({ trigger: 'session_complete', status: 'ok' })]);
    const original = path.join(workspace, 'notes', '计划 #1.txt');
    await writeFile(original, 'later local edits');
    await writeFile(path.join(workspace, 'marker.txt'), 'later-edit');
    await dialog.getByRole('button', { name: '刷新' }).click();
    const select = dialog.getByRole('combobox');
    await expect(select.locator('option:checked')).toContainText('会话完成');
    const preview = async (contents: string) => {
      await dialog.getByRole('button', { name: 'notes', exact: true }).click();
      await dialog.getByRole('button', { name: '计划 #1.txt' }).click();
      await expect(dialog.locator('pre')).toHaveText(contents);
    };
    await preview('after dispatch');
    const [first] = await checkpoints();
    await select.selectOption(first.checkpoint_id);
    await preview('before dispatch');
    await dialog.screenshot({ path: test.info().outputPath('session-traceback.png'), scale: 'css' });
    await dialog.getByRole('button', { name: '确认回滚并启动新会话' }).click();
    const origin = page.locator('.run-detail:visible .traceback-origin');
    await expect(origin).toContainText(id, { timeout: 15_000 });
    const runs = await page.evaluate(() => window.executionBackend.listRuns());
    expect(runs).toHaveLength(2);
    const fork = runs.find(run => run.id !== id)!;
    expect(fork.traceback).toMatchObject({ origin: id, checkpoint: first.checkpoint_id });
    const directory = fork.traceback!.directory;
    expect(directory).not.toBe(workspace);
    await expect(origin).toContainText(directory);
    await expect
      .poll(async () => readFile(path.join(directory, 'resumed.txt'), 'utf8').catch(() => ''))
      .toBe('before dispatch');
    expect(await readFile(original, 'utf8')).toBe('later local edits');
    expect(existsSync(path.join(workspace, 'resumed.txt'))).toBe(false);
    expect(await readFile(path.join(workspace, 'marker.txt'), 'utf8')).toBe('later-edit');
    expect(await readFile(path.join(directory, 'marker.txt'), 'utf8')).toBe('at-checkpoint');
    await expect(page.locator('.run-detail:visible .session-answer')).toContainText('resumed from snapshot');
    await page.screenshot({ path: test.info().outputPath('traceback-result.png'), scale: 'css' });
    await origin.getByRole('button', { name: id }).click();
    await expect(page.locator('.run-detail:visible .run-overview-stats').first()).toContainText(id);
    await button('会话回滚').click();
    await dialog.getByRole('button', { name: '禁用插件' }).click();
    await expect(dialog).toContainText('未启用');
    await expect(dialog.getByRole('combobox')).toHaveCount(0);
  } finally {
    provider.close();
    await app.close();
  }
});
