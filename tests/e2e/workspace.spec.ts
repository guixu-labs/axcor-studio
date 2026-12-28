import { launchWorkbench, selectFileMenuItem, workbenchPage } from './launch';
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
    await fs.mkdir(path.join(workspaceDir, 'folder.v1', 'nested'), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, 'folder.v1', 'nested', 'note.txt'), 'note');
    await fs.writeFile(path.join(workspaceDir, 'Thumbs.db'), '');
    await fs.writeFile(path.join(workspaceDir, 'workflow.md'), '# E2E workflow\n\nSteps here.\n');
    await fs.writeFile(path.join(workspaceDir, 'src', 'main.ts'), 'export const value = 42;\n');
    await fs.writeFile(path.join(workspaceDir, '.vscode', 'settings.json'), '{}');
    await fs.writeFile(path.join(workspaceDir, '.vscode', 'existing.json'), '{}');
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

  test('switches folders and returns to the startup chooser from the top bar', async () => {
    const menu = window.locator('.topbar-navigation button');
    await menu.click();
    await expect(window.locator('#workspace-menu')).toContainText(workspaceDir);
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    await window.getByText('切换文件夹…').click();
    await expect(menu).toHaveAttribute('title', workspaceDir);
    const next = path.join(workspaceDir, 'src');
    await app.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, next);
    await menu.click();
    const closed = window.waitForEvent('close');
    await window.getByText('切换文件夹…').click();
    await closed;
    window = await workbenchPage(app, false);
    await expect(window.locator('.topbar-navigation button')).toHaveAttribute('title', next);
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await expect(window.locator('.file-entry', { hasText: 'main.ts' })).toBeVisible();
    await window.locator('.topbar-navigation button').click();
    const opened = app.waitForEvent('window');
    await window.getByText('返回启动页').click();
    const startup = await opened;
    await expect(startup.getByRole('heading', { name: '打开工作区' })).toBeVisible();
    await expect(startup.locator('.startup-recent')).toContainText('src');
    await startup.getByTitle(workspaceDir, { exact: true }).click();
    window = await workbenchPage(app, false);
    await expect(window.locator('.topbar-navigation button')).toHaveAttribute('title', workspaceDir);
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await expect(window.locator('.file-entry', { hasText: 'workflow.md' })).toBeVisible();
  });

  test('returns from a manually selected experiment folder via menu and picker', async () => {
    const experiment = await fs.mkdtemp(path.join(os.tmpdir(), 'experiment-'));
    const switchTo = async (root: string, back = false) => {
      if (!back) {
        await app.evaluate(({ dialog }, selected) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
        }, root);
      }
      await window.locator('.topbar-navigation button').click();
      const action = back ? '返回工作区 · ' + path.basename(root) : '切换文件夹…';
      const closed = window.waitForEvent('close');
      await window.getByRole('button', { name: action, exact: true }).click();
      await closed;
      window = await workbenchPage(app, false);
      await expect(window.locator('.topbar-navigation button')).toHaveAttribute('title', root);
      await window.getByRole('button', { name: '文件', exact: true }).click();
      const file = root === experiment ? 'snapshot.md' : 'workflow.md';
      await expect(window.locator('.file-entry', { hasText: file })).toBeVisible();
    };
    try {
      await fs.writeFile(path.join(experiment, 'snapshot.md'), 'snapshot');
      await switchTo(experiment);
      await switchTo(workspaceDir, true);
      await switchTo(experiment);
      await switchTo(workspaceDir);
    } finally {
      await fs.rm(experiment, { recursive: true, force: true });
    }
  });

  test('keeps unsaved edits when returning to startup is blocked', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window.locator('.file-entry', { hasText: 'workflow.md' }).click();
    await window.locator('.monaco-editor').click();
    await window.keyboard.insertText('draft');
    await window.locator('.topbar-navigation button').click();
    await window.getByText('返回启动页').click();
    await expect(window.getByText('请先保存或放弃文件修改，再切换工作区。')).toBeVisible();
    await expect(window.locator('.monaco-editor .view-lines')).toContainText('draft');
  });

  test('shows a file hint instead of home until a file opens', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    const hint = window.getByText('从左侧工作区打开文件');
    await expect(hint).toBeVisible();
    await expect(window.locator('.home-wrap')).toBeHidden();
    await window.locator('.file-entry', { hasText: 'workflow.md' }).click();
    await expect(window.locator('.monaco-editor')).toBeVisible();
    await expect(hint).toBeHidden();
    await window.getByRole('button', { name: '关闭 workflow.md', exact: true }).click();
    await expect(hint).toBeVisible();
    await window.getByRole('button', { name: '首页', exact: true }).click();
    await expect(window.locator('.home-wrap h1')).toBeVisible();
    await expect(hint).toBeHidden();
  });

  test('updates workspace typography', async () => {
    const heading = window.locator('.home-wrap h1');
    const file = window.locator('.tree-name', { hasText: 'workflow.md' });
    const headingSize = () => heading.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const initialSize = await headingSize();
    await window.locator('.rail-settings').click();
    await window.getByLabel('界面字体').click();
    await window.getByRole('option', { name: 'JetBrains Mono' }).click();
    await window.getByLabel('界面字号').selectOption('21');
    await window.keyboard.press('Escape');
    await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
    expect(await headingSize()).toBeCloseTo(initialSize * 1.5, 1);
    await window.getByRole('button', { name: '文件', exact: true }).click();
    for (const label of [file, window.locator('.explorer-workspace-path')]) {
      await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
    }
    await expect(file).toHaveCSS('font-size', '18px');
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

  test('opens a file menu by right click or keyboard and acts on the targeted file', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    const explorer = window.getByRole('complementary', { name: '工作区', exact: true });
    await explorer.getByRole('button', { name: '.vscode', exact: true }).click();
    const file = explorer.getByRole('button', { name: 'settings.json', exact: true });
    const rightClick = () => file.click({ button: 'right' });
    const labels = ['新建文件', '新建文件夹', '打开文件', '复制路径', '复制相对路径', '重命名', '删除'];
    const relative = await selectFileMenuItem(app, '复制相对路径', rightClick);
    expect(relative).toEqual({ labels, copied: '.vscode/settings.json' });
    await expect(window.getByRole('tab')).toHaveCount(0);

    const absolute = await selectFileMenuItem(app, '复制路径', () => file.press('Shift+F10'));
    expect(absolute).toEqual({ labels, copied: path.join(workspaceDir, '.vscode', 'settings.json') });

    const open = await selectFileMenuItem(app, '打开文件', rightClick);
    expect(open).toEqual({ labels });
    await expect(window.getByRole('tab', { name: 'settings.json', exact: true })).toBeVisible();
  });

  test('renames and deletes a file through its menu with conflict and draft protection', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    await window.getByRole('button', { name: '文件', exact: true }).click();
    const explorer = window.getByRole('complementary', { name: '工作区', exact: true });
    await explorer.getByRole('button', { name: '.vscode', exact: true }).click();
    const original = explorer.getByRole('button', { name: 'settings.json', exact: true });
    await original.click();

    const openRename = () => selectFileMenuItem(app, '重命名', () => original.click({ button: 'right' }));
    const field = explorer.getByRole('textbox', { name: '文件名' });
    await openRename();
    await expect(window.getByRole('dialog', { name: '重命名', exact: true })).toHaveCount(0);
    await expect(field).toHaveValue('settings.json');
    await expect(field).toBeFocused();
    expect(
      await field.evaluate((input: HTMLInputElement) =>
        input.value.slice(input.selectionStart!, input.selectionEnd!),
      ),
    ).toBe('settings');
    await field.fill('cancelled.json');
    await field.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(original).toBeFocused();

    await openRename();
    await field.fill('existing.json');
    await field.press('Enter');
    const error = window.getByRole('dialog', { name: '操作失败', exact: true });
    await expect(error).toContainText('already exists');
    await error.getByRole('button', { name: '关闭' }).click();
    await openRename();
    await field.fill('a'.repeat(300) + '.json');
    await field.press('Enter');
    await expect(error).toContainText('ENAMETOOLONG');
    expect(await error.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await error.getByRole('button', { name: '关闭' }).click();
    await openRename();
    await expect(field).toBeEditable();
    await field.fill('renamed.json');
    await field.press('Enter');
    await expect(field).toHaveCount(0);
    await expect(original).toHaveCount(0);
    await expect(window.getByRole('tab', { name: 'renamed.json', exact: true })).toBeVisible();

    const renamed = explorer.getByRole('button', { name: 'renamed.json', exact: true });
    await selectFileMenuItem(app, '删除', () => renamed.click({ button: 'right' }));
    const remove = window.getByRole('dialog', { name: '删除', exact: true });
    await remove.getByRole('button', { name: '取消', exact: true }).click();
    await expect(renamed).toBeVisible();

    await window.locator('.monaco-editor').click();
    await window.keyboard.press('ControlOrMeta+a');
    await window.keyboard.insertText('true');
    await selectFileMenuItem(app, '删除', () => renamed.click({ button: 'right' }));
    await expect(remove.getByRole('alert')).toContainText('未保存改动');
    await expect(remove.getByRole('button', { name: '删除', exact: true })).toBeDisabled();
    await remove.getByRole('button', { name: '取消', exact: true }).click();
    await window.getByRole('button', { name: '保存 · .vscode/renamed.json' }).click();
    await expect.poll(() => fs.readFile(path.join(workspaceDir, '.vscode', 'renamed.json'), 'utf8')).toBe('true');

    await selectFileMenuItem(app, '删除', () => renamed.click({ button: 'right' }));
    await remove.getByRole('button', { name: '删除', exact: true }).click();
    await expect(remove).toBeHidden();
    await expect(renamed).toHaveCount(0);
    await expect(window.getByRole('tab', { name: 'renamed.json', exact: true })).toHaveCount(0);
    await expect(fs.stat(path.join(workspaceDir, '.vscode', 'renamed.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  test('creates a root folder and a nested file through the menu', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    const explorer = window.getByRole('complementary', { name: '工作区', exact: true });
    const field = explorer.getByRole('textbox');
    await selectFileMenuItem(app, '新建文件夹', () =>
      explorer.locator('.explorer-workspace-path').click({ button: 'right' }),
    );
    await field.fill('created');
    await field.press('Enter');
    const folder = explorer.getByRole('button', { name: 'created', exact: true });
    await selectFileMenuItem(app, '新建文件', () => folder.click({ button: 'right' }));
    await field.fill('new.txt');
    await field.press('Enter');
    const created = explorer.getByRole('button', { name: 'new.txt', exact: true });
    await expect(created).toBeVisible();
    const sibling = () => selectFileMenuItem(app, '新建文件', () => created.click({ button: 'right' }));
    await sibling();
    await field.fill('new.txt');
    await field.press('Enter');
    const error = window.getByRole('dialog', { name: '操作失败', exact: true });
    await expect(error).toContainText('already exists');
    await error.getByRole('button', { name: '关闭' }).click();
    await sibling();
    await field.fill('cancelled.txt');
    await field.press('Escape');
    await expect(field).toHaveCount(0);
    expect(await fs.readdir(path.join(workspaceDir, 'created'))).toEqual(['new.txt']);
    expect(await fs.readFile(path.join(workspaceDir, 'created', 'new.txt'), 'utf8')).toBe('');
  });

  test('copies, renames and removes folders through the menu', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    const explorer = window.getByRole('complementary', { name: '工作区', exact: true });
    const folder = explorer.getByRole('button', { name: 'folder.v1', exact: true });
    const rightClick = () => folder.click({ button: 'right' });
    const copied = await selectFileMenuItem(app, '复制相对路径', rightClick);
    expect(copied.copied).toBe('folder.v1');
    const labels = ['新建文件', '新建文件夹', '复制路径', '复制相对路径', '重命名', '删除文件夹'];
    expect(copied.labels).toEqual(labels);
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    const expandedMenu = await selectFileMenuItem(app, '复制相对路径', () => folder.press('Shift+F10'));
    expect(expandedMenu.labels).toEqual(labels);
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await folder.click();
    await explorer.getByRole('button', { name: 'nested', exact: true }).click();
    await explorer.getByRole('button', { name: 'note.txt', exact: true }).click();

    const noteTab = window.getByRole('tab', { name: 'note.txt', exact: true });
    await expect(noteTab).toBeVisible();
    await window.locator('.monaco-editor').click();
    await window.keyboard.press('ControlOrMeta+a');
    await window.keyboard.insertText('moved draft');
    await expect(noteTab).toHaveAttribute('aria-description', '有未保存的修改');

    await selectFileMenuItem(app, '重命名', rightClick);
    const field = explorer.getByRole('textbox', { name: '文件夹名称' });
    await expect(field).toBeFocused();
    expect(await field.evaluate((input: HTMLInputElement) => input.selectionEnd)).toBe('folder.v1'.length);
    await field.fill('folder-renamed');
    await field.press('Enter');
    await expect(field).toHaveCount(0);
    const renamed = explorer.getByRole('button', { name: 'folder-renamed', exact: true });
    await expect(renamed).toBeVisible();
    await expect(noteTab).toHaveAttribute('aria-description', '有未保存的修改');
    await expect(window.locator('.view-lines')).toContainText('moved draft');
    const note = path.join(workspaceDir, 'folder-renamed', 'nested', 'note.txt');
    expect(await fs.readFile(note, 'utf8')).toBe('note');
    await window.locator('.monaco-editor').click();
    await window.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => fs.readFile(note, 'utf8')).toBe('moved draft');

    await window.locator('.monaco-editor').click();
    await window.keyboard.press('ControlOrMeta+a');
    await window.keyboard.insertText('discarded draft');
    await expect(noteTab).toHaveAttribute('aria-description', '有未保存的修改');
    const removeFolder = () => selectFileMenuItem(app, '删除文件夹', () => renamed.click({ button: 'right' }));
    await removeFolder();
    const remove = window.getByRole('dialog', { name: '删除文件夹', exact: true });
    const confirm = remove.getByRole('button', { name: '删除文件夹', exact: true });
    await expect(remove).toContainText('所有内容');
    await expect(remove).toContainText('未保存改动也会丢弃');
    await expect(confirm).toBeEnabled();
    await remove.getByRole('button', { name: '取消', exact: true }).click();
    await expect(noteTab).toHaveAttribute('aria-description', '有未保存的修改');
    await expect(window.locator('.view-lines')).toContainText('discarded draft');
    expect(await fs.readFile(note, 'utf8')).toBe('moved draft');

    await removeFolder();
    await confirm.click();
    await expect(remove).toBeHidden();
    await expect(renamed).toHaveCount(0);
    await expect(noteTab).toHaveCount(0);
    await expect(fs.stat(path.join(workspaceDir, 'folder-renamed'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

test('keeps the workbench alive when native visibility lags behind the startup handoff', async () => {
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('handoff-profile')],
  });
  try {
    const chooser = await app.firstWindow();
    await app.evaluate(({ app }) => {
      app.once('browser-window-created', (_event, window) => {
        // Let the native window become visible on the next turn, after the splash closes.
        const show = window.show.bind(window);
        window.show = () => {
          window.show = show;
          setImmediate(show);
        };
      });
    });
    const page = await workbenchPage(app);
    expect(chooser.isClosed()).toBe(true);
    await expect(page.locator('.app-shell')).toBeVisible();
  } finally {
    await app.close();
  }
});

test('closing the startup chooser explicitly still quits the app', async () => {
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('close-profile')],
  });
  try {
    const chooser = await app.firstWindow();
    const closed = app.waitForEvent('close', { timeout: 10000 });
    await chooser.getByRole('button', { name: '关闭启动窗口' }).click();
    await closed;
  } finally {
    await app.close();
  }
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

    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(page.getByRole('heading', { name: '最近运行' })).toBeVisible();
    await expect(header).toBeHidden();
    await page.getByRole('button', { name: '版本', exact: true }).click();
    await expect(header).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Git', exact: true })).toBeVisible();
    const panel = page.getByRole('complementary', { name: '版本', exact: true });
    const initialize = panel.getByRole('button', { name: '初始化 Git', exact: true });
    await expect(panel.getByText('当前工作区还没有 Git 仓库。初始化后即可创建首次提交。')).toBeVisible();
    await expect(initialize).toBeInViewport();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '确认保存版本' })).toHaveCount(0);
    await expect(fs.access(path.join(root, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
    await initialize.click();
    await expect(panel.getByRole('status')).toContainText('当前分支还没有提交');
    await expect(initialize).toHaveCount(0);
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    const branch = git('symbolic-ref', '--short', 'HEAD');
    await expect(panel.locator('.git-head')).toContainText(branch);
    await expect(panel.getByText('当前版本', { exact: true })).toHaveCount(0);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '检出到编辑区' })).toHaveCount(0);
    const row = panel.locator('.git-files .sidebar-row').filter({ hasText: longPath });
    await expect(row.getByText('U', { exact: true })).toBeVisible();
    await expect(row.locator('code')).toHaveAttribute('title', longPath);
    expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

    await panel.locator('.git-files .sidebar-row').filter({ hasText: 'workflow.yaml' }).click();
    await expect(panel.locator('.git-patch')).toContainText('workflow: first');
    await panel.getByRole('button', { name: '打开文件', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'workflow.yaml' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: '版本', exact: true }).click();
    const save = panel.getByRole('button', { name: '保存版本', exact: true });
    await expect(save).toBeInViewport();
    await save.click();
    const dialog = page.getByRole('dialog', { name: '保存版本', exact: true });
    await expect(dialog).toContainText(longPath);
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(git('diff', '--cached', '--name-only')).toBe('');
    await save.click();
    await expect(panel.getByRole('button', { name: '确认保存版本' })).toBeDisabled();
    const stage = dialog.getByRole('button', { name: '暂存当前工作区' });
    await expect(stage).toBeEnabled();
    const stageBackground = await stage.evaluate(button => getComputedStyle(button).backgroundColor);
    await stage.click();
    await expect(dialog.getByText('已暂存', { exact: true })).toHaveCount(2);
    await expect(stage).toBeDisabled();
    await expect(stage).not.toHaveCSS('background-color', stageBackground);
    const submit = panel.getByRole('button', { name: '确认保存版本' });
    const description = dialog.getByLabel('提交说明');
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
    await expect(dialog.getByLabel('提交说明')).toHaveValue('first version');
    await expect(panel.getByLabel('版本名称')).toHaveValue('v1.0.0');
    expect(git('tag', '--list')).toBe('');
    await expect(submit).toBeEnabled();
    await fs.rm(hook);
    await submit.click();
    await expect(panel.getByText('没有已保存的变更。')).toBeVisible();
    await expect(save).toHaveCount(0);
    const commit = git('rev-parse', 'HEAD');
    await expect(panel.locator('.git-head')).toHaveText(branch + ' · HEAD ' + commit.slice(0, 12) + ' · v1.0.0');
    await expect(panel.locator('.git-head')).toHaveAttribute('title', commit);
    expect(git('rev-parse', 'refs/tags/v1.0.0')).toBe(commit);
    expect(git('show', 'HEAD:workflow.yaml')).toBe('workflow: first');
    await panel.getByRole('button', { name: '版本历史', exact: true }).click();
    const currentVersion = panel.locator('dt', { hasText: '当前版本' }).locator('..').locator('dd');
    await expect(currentVersion).toHaveText('v1.0.0');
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

test('reviews and commits selected Git hunks while keeping the other edits', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-git-review-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  const file = path.join(root, 'pipeline.yaml');
  const base = ['timeout: 60', ...Array.from({ length: 15 }, (_, i) => '# node ' + i), 'retry: 1', ''].join('\n');
  await fs.writeFile(file, base);
  git('add', '.');
  git('commit', '-qm', 'Initial workflow');
  const changed = base.replace('60', '120').replace('retry: 1', 'retry: 3');
  await fs.writeFile(file, changed);
  const app = await launchWorkbench({
    args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
    workspace: root,
  });
  try {
    const page = await workbenchPage(app);
    await page.getByRole('button', { name: '版本', exact: true }).click();
    const panel = page.locator('.versions-content');
    const action = (name: string) => panel.getByRole('button', { name, exact: true });
    const hunk = action('暂存此块');
    await expect(hunk).toHaveCount(2);
    await page.locator('.rail-settings').click();
    await page.getByRole('dialog', { name: '设置' }).getByLabel('主题', { exact: true }).click();
    await page.getByRole('option', { name: 'Axcor Light' }).click();
    await page.keyboard.press('Escape');
    await expect(hunk.first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('review.png'), scale: 'css' });
    await hunk.first().click();
    await expect(hunk).toHaveCount(1);
    expect(git('diff', '--cached')).toContain('+timeout: 120');
    await panel.locator('.git-group').first().locator('.sidebar-row').click();
    await action('取消暂存此块').click();
    await expect(hunk).toHaveCount(2);
    expect(git('diff', '--cached')).toBe('');
    await action('暂存文件 pipeline.yaml').click();
    await expect(action('取消暂存此块')).toHaveCount(2);
    await action('取消暂存文件 pipeline.yaml').click();
    await expect(hunk).toHaveCount(2);
    const nativeWindow = await app.browserWindow(page);
    await nativeWindow.evaluate(window => window.setSize(900, 640));
    await page.screenshot({ path: test.info().outputPath('compact.png'), scale: 'css' });
    await expect(hunk.first()).toBeInViewport();
    await hunk.first().click();
    await expect(hunk).toHaveCount(1);
    await panel.locator('.git-message').fill('Increase timeout');
    await action('提交').click();
    await expect(panel.locator('.git-recent')).toContainText('Increase timeout');
    expect(git('show', 'HEAD:pipeline.yaml')).toBe(base.replace('60', '120').trim());
    expect(git('diff')).toContain('+retry: 3');
    expect(await fs.readFile(file, 'utf8')).toBe(changed);
    const discard = page.getByRole('dialog', { name: '放弃此块' });
    await panel.locator('.git-hunk-title').getByText('放弃此块').click();
    await discard.getByRole('button', { name: '取消' }).click();
    expect(await fs.readFile(file, 'utf8')).toBe(changed);
    await panel.locator('.git-hunk-title').getByText('放弃此块').click();
    await discard.getByRole('button', { name: '放弃此块' }).click();
    await expect(panel.getByText('没有已保存的变更。')).toBeVisible();
    expect(git('status', '--porcelain')).toBe('');
    await panel.locator('.git-clean').getByText('Increase timeout').click();
    await expect(page.locator('.git-commit-diff')).toContainText('timeout: 120');
    await expect(page.locator('.git-commit-diff')).not.toContainText('retry: 3');
    const details = page.getByRole('tabpanel', { name: '版本详情' });
    const recent = panel.getByRole('group', { name: '最近提交' });
    const latest = git('rev-parse', 'HEAD');
    const initial = git('rev-parse', 'HEAD^');
    await recent.getByText('Initial workflow', { exact: true }).click();
    await expect(details.getByRole('heading')).toHaveText('Initial workflow');
    await expect(details).toContainText(initial);
    await expect(details.locator('.git-commit-diff')).toContainText('retry: 1');
    await expect(details.locator('.git-commit-diff')).not.toContainText('timeout: 120');
    await recent.getByText('Increase timeout', { exact: true }).click();
    await expect(details.getByRole('heading')).toHaveText('Increase timeout');
    await expect(details).toContainText(latest);
    await expect(details.locator('.git-commit-diff')).toContainText('timeout: 120');
    await page.getByRole('button', { name: '关闭 Increase timeout', exact: true }).click();
    await expect(details.getByRole('heading')).toHaveText('Initial workflow');
    await recent.getByText('Increase timeout', { exact: true }).click();
    await expect(details).toContainText(latest);
    expect(git('rev-parse', 'HEAD')).toBe(latest);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
