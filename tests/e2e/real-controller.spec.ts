import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { confirmRun, launchWorkbench, workbenchPage } from './launch';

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

async function launch(home: string, name: string, port: number, hook: number) {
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
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page
      .locator('.file-list')
      .getByRole('button', { name: /workflow\.yaml/ })
      .click();
    await expect(page.getByRole('heading', { name: 'workflow.yaml', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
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
    await button('运行配置 · verify.yaml').click();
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
