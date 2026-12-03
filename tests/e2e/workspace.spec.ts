import { launchWorkbench, selectFileMenuItem, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Page } from 'playwright';
import fs from 'node:fs/promises';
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

  test('shows the selected workspace tree and opens non-markdown files', async () => {
    await expect(window.getByRole('button', { name: '工作台', exact: true })).toHaveAttribute('aria-current', 'page');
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
    const explorer = window.locator('.workspace-explorer');
    await explorer.getByRole('button', { name: '.vscode', exact: true }).click();
    const file = explorer.getByRole('button', { name: 'settings.json', exact: true });
    const rightClick = () => file.click({ button: 'right' });
    const labels = ['打开文件', '复制路径', '复制相对路径', '重命名', '删除'];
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
    const explorer = window.locator('.workspace-explorer');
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
    await expect(explorer.getByRole('alert')).toContainText('already exists');
    await field.fill('a'.repeat(300) + '.json');
    await field.press('Enter');
    const error = explorer.getByRole('alert');
    await expect(error).toContainText('ENAMETOOLONG');
    expect(await error.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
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
    await window.keyboard.press('ControlOrMeta+s');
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

  test('copies, renames and removes folders through the menu', async () => {
    const explorer = window.locator('.workspace-explorer');
    const folder = explorer.getByRole('button', { name: 'folder.v1', exact: true });
    const rightClick = () => folder.click({ button: 'right' });
    const copied = await selectFileMenuItem(app, '复制相对路径', rightClick);
    expect(copied.copied).toBe('folder.v1');
    const labels = ['复制路径', '复制相对路径', '重命名', '删除文件夹'];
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
    await expect(page.locator('.explorer-workspace-path')).toHaveText(root);
    await expect(page.locator('.file-list').getByRole('button', { name: 'workflow.md' })).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
