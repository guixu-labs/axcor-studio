import { launchWorkbench, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Page } from 'playwright';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

test.describe('workspace tree', () => {
  let app: ElectronApplication;
  let window: Page;
  let workspaceDir: string;

  test.beforeAll(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-e2e-ws-'));
    await fs.mkdir(path.join(workspaceDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, '.vscode'));
    await fs.mkdir(path.join(workspaceDir, 'node_modules'));
    await fs.writeFile(path.join(workspaceDir, 'Thumbs.db'), '');
    await fs.writeFile(path.join(workspaceDir, 'workflow.md'), '# E2E workflow\n\nSteps here.\n');
    await fs.writeFile(path.join(workspaceDir, 'src', 'main.ts'), 'export const value = 42;\n');
    await fs.writeFile(path.join(workspaceDir, '.vscode', 'settings.json'), '{}');
  });

  test.afterAll(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  test.beforeEach(async () => {
    app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
      workspace: workspaceDir,
    });
    window = await workbenchPage(app);
    window.on('pageerror', error => console.error(`[renderer:error] ${error.message}`));
    await window.waitForLoadState('domcontentloaded');
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
    await window.evaluate(() => localStorage.clear());
    await window.reload();
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
  });

  test.afterEach(async () => {
    if (app) await app.close();
  });

  test('applies font settings to both editor panes without replacing the open file', async () => {
    await window.evaluate(() => {
      localStorage.removeItem('workbench.typography');
      localStorage.setItem('workbench.font', JSON.stringify('arial'));
    });
    await window.reload();
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window.locator('.file-entry', { hasText: 'workflow.md' }).click();
    await window.getByRole('button', { name: '左右拆分编辑器' }).click();
    const panes = window.locator('.monaco-editor .view-lines');
    await expect(panes).toHaveCount(2);
    await window.locator('.rail-settings').click();
    await expect(window.getByLabel('界面字体')).toContainText('Arial');
    await expect(window.getByLabel('编辑器字体')).toContainText('Arial');
    await window.getByLabel('编辑器字体').click();
    await window.getByRole('option', { name: 'JetBrains Mono' }).click();
    await window.getByLabel('编辑器字号').selectOption('24');
    await expect(panes).toHaveCount(2);
    for (const pane of await panes.all()) {
      await expect(pane).toHaveCSS('font-size', '24px');
      await expect(pane).toHaveCSS('font-family', /JetBrains Mono/);
      await expect(pane).toContainText('E2E workflow');
    }
    await expect(window.getByLabel('界面字体')).toContainText('Arial');
  });

  test('shows the selected workspace tree and opens non-markdown files', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await expect(window.getByRole('button', { name: '文件', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(window.getByRole('heading', { name: '工作区', exact: true })).toBeVisible();
    await expect(window.locator('.file-entry', { hasText: 'src' })).toBeVisible();
    await expect(window.locator('.file-entry', { hasText: 'workflow.md' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'node_modules', exact: true })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Thumbs.db', exact: true })).toHaveCount(0);
    await expect(window.getByRole('tab')).toHaveCount(0);
    await expect(window.locator('.monaco-editor')).toHaveCount(0);
    // Expand the src directory and open the TypeScript file.
    await window.getByRole('button', { name: 'src', exact: true }).click();
    await window.locator('.file-entry', { hasText: 'main.ts' }).click();
    await expect(window.locator('.view-lines', { hasText: 'export const value = 42' })).toBeVisible();
    await window.getByRole('button', { name: '.vscode', exact: true }).click();
    await window.getByRole('button', { name: 'settings.json', exact: true }).click();
    await expect(window.getByRole('tab', { name: 'settings.json' })).toBeVisible();
    await window.locator('.file-entry', { hasText: 'workflow.md' }).click();
    await expect(window.getByRole('heading', { name: 'workflow.md' })).toBeVisible();
  });
});

test('chooses a local directory before checking services or opening the workspace', async () => {
  const root = test.info().outputPath('selected-workspace');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'workflow.md'), '# Selected at startup\n');
  const app = await launchWorkbench({
    args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
  });
  try {
    const startup = await app.firstWindow();
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    const local = startup.getByRole('button', { name: '打开本地工作区' });
    await local.click();
    await expect(local).toBeEnabled();
    await expect(startup.locator('.startup-services')).toHaveCount(0);

    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, root);
    await local.click();
    const page = await workbenchPage(app, false);
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await expect(page.locator('.explorer-workspace-path')).toHaveText(root);
    await expect(page.locator('.file-list').getByRole('button', { name: 'workflow.md' })).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('initializes a plain workspace and creates its first version from the version page', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-e2e-git-init-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  await fs.writeFile(path.join(root, 'workflow.yaml'), 'workflow: first\n');
  const longPath = `.workflow/${'0123456789abcdef'.repeat(6)}/user_prompt.md`;
  await fs.mkdir(path.dirname(path.join(root, longPath)), { recursive: true });
  await fs.writeFile(path.join(root, longPath), 'Fixture run output\n');
  const app = await launchWorkbench({
    args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
    workspace: root,
  });
  try {
    const page = await workbenchPage(app);
    const nativeWindow = await app.browserWindow(page);
    await nativeWindow.evaluate(window => window.setSize(900, 640));
    await page.getByRole('button', { name: '文件', exact: true }).click();
    const header = page.locator('.sidebar-frame .sidebar-heading');
    const headerBox = await header.boundingBox();
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(page.getByRole('heading', { name: '最近运行' })).toBeVisible();
    await expect(header).toBeHidden();
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    expect(await header.boundingBox()).toEqual(headerBox);
    const panel = page.getByRole('complementary', { name: '版本', exact: true });
    const initialize = panel.getByRole('button', { name: '初始化 Git', exact: true });
    await expect(panel.getByText('当前工作区还没有 Git 仓库。初始化后即可创建首次提交。')).toBeVisible();
    await expect(initialize).toBeInViewport();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '提交版本' })).toHaveCount(0);
    await expect(fs.access(path.join(root, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
    await initialize.click();
    await expect(panel.getByRole('status')).toContainText('当前分支还没有提交');
    await expect(initialize).toHaveCount(0);
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    const branch = git('symbolic-ref', '--short', 'HEAD');
    await expect(panel.locator('dt', { hasText: '版本分支' }).locator('..')).toContainText(branch);
    await expect(panel.getByText('当前版本', { exact: true })).toHaveCount(0);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '检出到编辑区' })).toHaveCount(0);
    const row = panel.locator('.sidebar-row').filter({ hasText: longPath });
    await expect(row.getByText('未暂存', { exact: true })).toBeVisible();
    await expect(row.locator('code')).toHaveAttribute('title', longPath);
    expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

    await expect(panel.getByRole('button', { name: '提交版本' })).toBeDisabled();
    const stage = panel.getByRole('button', { name: '暂存当前工作区' });
    await expect(stage).toBeEnabled();
    const stageBackground = await stage.evaluate(button => getComputedStyle(button).backgroundColor);
    await stage.click();
    await expect(panel.getByText('已暂存', { exact: true })).toHaveCount(2);
    await expect(stage).toBeDisabled();
    await expect(stage).not.toHaveCSS('background-color', stageBackground);
    const submit = panel.getByRole('button', { name: '提交版本' });
    const description = panel.getByLabel('提交说明');
    const error = page.getByRole('dialog', { name: '操作失败', exact: true });
    const closeError = error.getByRole('button', { name: '关闭', exact: true });
    await description.fill('   ');
    await submit.click();
    await expect(error).toHaveAccessibleDescription('请填写提交说明。');
    await expect(error).toBeInViewport();
    await closeError.click();
    await expect(description).toBeFocused();
    await expect(description).toHaveCSS('outline-offset', '-2px');
    await expect(description).toHaveAttribute('aria-invalid', 'true');
    expect(git('rev-list', '--all', '--count')).toBe('0');
    await description.fill('first version');
    await expect(error).toBeHidden();
    const tag = panel.getByRole('checkbox', { name: '同时打标签', exact: true });
    await expect(tag).not.toBeChecked();
    await tag.check();
    await submit.click();
    await expect(error).toHaveAccessibleDescription('请填写版本名称。');
    await closeError.click();
    await expect(panel.getByLabel('版本名称')).toBeFocused();
    await panel.getByLabel('版本名称').fill('v1.0.0');
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    const hookError = `Fixture validator rejected ${'very-long-path/'.repeat(12)}workflow.yaml`;
    await fs.writeFile(hook, `#!/bin/sh\nprintf '%s\\n' '${hookError}' >&2\nexit 1\n`, { mode: 0o700 });
    await submit.click();
    await expect(error).toContainText(hookError);
    expect(await error.locator('p').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await closeError.click();
    await expect(panel.getByLabel('提交说明')).toHaveValue('first version');
    await expect(panel.getByLabel('版本名称')).toHaveValue('v1.0.0');
    expect(git('tag', '--list')).toBe('');
    await expect(submit).toBeEnabled();
    await fs.rm(hook);
    await submit.click();
    const summary = panel.locator('dl');
    await expect(summary.locator('dt')).toHaveText(['版本分支', '当前版本']);
    const currentVersion = summary.locator('dt', { hasText: '当前版本' }).locator('..').locator('dd');
    await expect(currentVersion).toHaveText('v1.0.0');
    await expect(panel.getByText('已创建 Git 提交。', { exact: true })).toHaveCount(0);
    const commit = git('rev-parse', 'HEAD');
    expect(git('rev-parse', 'refs/tags/v1.0.0')).toBe(commit);
    expect(git('show', 'HEAD:workflow.yaml')).toBe('workflow: first');
    await expect(currentVersion).toHaveAttribute('title', commit);
    await expect(panel.getByText('工作区没有改动。')).toBeVisible();
    await expect(submit).toHaveCount(0);
    await panel.getByRole('button', { name: '版本历史', exact: true }).click();
    const checkoutGroup = panel.getByRole('group', { name: '检出版本', exact: true });
    const checkout = checkoutGroup.getByRole('button', { name: '检出到编辑区' });
    const releases = checkoutGroup.getByRole('group', { name: '版本', exact: true });
    const recent = checkoutGroup.getByRole('group', { name: '最近提交', exact: true });
    await expect(releases.getByRole('radio', { name: 'v1.0.0', exact: true })).toBeVisible();
    await expect(recent.getByRole('radio', { name: /v1\.0\.0.*first/ })).toBeVisible();
    await expect(checkout).toBeInViewport();
    await expect(checkout).toBeDisabled();
    await recent.getByRole('radio', { name: /v1\.0\.0.*first/ }).check();
    await expect(checkout).toBeEnabled();

    git('commit', '--allow-empty', '-m', 'unnamed version');
    const unnamedCommit = git('rev-parse', 'HEAD');
    await panel.getByRole('button', { name: '刷新版本' }).click();
    await expect(currentVersion).toHaveText(unnamedCommit.slice(0, 12));
    await expect(currentVersion).toHaveAttribute('title', unnamedCommit);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('recent workspaces reopen directly and a moved directory leaves the chooser usable', async () => {
  const root = test.info().outputPath('op-lab');
  const args = ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('recent-profile')];
  await fs.mkdir(root, { recursive: true });
  let app = await launchWorkbench({ args, workspace: root });
  try {
    const first = await app.firstWindow();
    const empty = first.getByText('打开过的工作区会显示在这里。');
    await expect(empty).toBeInViewport({ ratio: 1 });
    const bottomGap = await empty.evaluate(element => innerHeight - element.getBoundingClientRect().bottom);
    expect(bottomGap).toBeGreaterThanOrEqual(16);
    expect(bottomGap).toBeLessThanOrEqual(32);
    await expect(first.getByRole('button', { name: '打开本地工作区' })).toBeInViewport({ ratio: 1 });
    await expect(first.getByRole('button', { name: '连接远程工作区' })).toBeInViewport({ ratio: 1 });
    expect(await first.evaluate(() => window.startup.chooseLocal(root))).toBeUndefined();
    await workbenchPage(app);
    await app.close();

    app = await launchWorkbench({ args });
    const startup = await app.firstWindow();
    const recent = startup.getByRole('button', { name: /op-lab.*本地/ });
    await expect(recent).toBeInViewport({ ratio: 1 });
    await recent.focus();
    await recent.press('Enter');
    const reopened = await workbenchPage(app, false);
    expect(await reopened.evaluate(async () => (await window.workbench.getWorkspace())?.root)).toBe(root);
    await app.close();

    await fs.rename(root, root + '-moved');
    app = await launchWorkbench({ args });
    const chooser = await app.firstWindow();
    const rows = chooser.getByRole('region', { name: '最近打开' }).getByRole('button');
    await expect(rows).toHaveCount(1);
    await rows.click();
    await expect(chooser.getByRole('alert')).toContainText('无法访问此目录');
    await expect(chooser.locator('.startup-services')).toHaveCount(0);
    await chooser.getByRole('button', { name: '打开本地工作区' }).click();
    await workbenchPage(app, false);
  } finally {
    await app.close();
  }
});
