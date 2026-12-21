import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { launchWorkbench, workbenchPage } from './launch';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const versions = (page: Page) => page.getByRole('button', { name: '版本', exact: true });
const pickVersion = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });

test('publishes versions in one Studio clone and fetches and reopens them in another', async () => {
  test.setTimeout(60_000);
  const directory = test.info().outputPath('repositories');
  await fs.mkdir(directory, { recursive: true });
  const remote = path.join(directory, 'remote.git');
  const author = path.join(directory, 'author');
  const reviewer = path.join(directory, 'reviewer');
  git(directory, 'init', '--bare', '--initial-branch=main', remote);
  git(directory, 'clone', remote, author);
  git(author, 'config', 'user.name', 'Axcor fixture');
  git(author, 'config', 'user.email', 'fixture@example.test');
  await fs.writeFile(path.join(author, 'workflow.yaml'), 'workflow: original\n');
  git(author, 'add', '.');
  git(author, 'commit', '-m', 'Original workflow');
  git(author, 'push', 'origin', 'main');
  git(directory, 'clone', remote, reviewer);
  git(author, 'switch', '-c', 'candidate');
  await fs.writeFile(path.join(author, 'workflow.yaml'), 'workflow: candidate\n');
  git(author, 'commit', '-am', 'Candidate workflow');
  git(author, 'tag', '-a', 'v2', '-m', 'Release candidate');
  git(author, 'config', 'push.followTags', 'true');
  git(author, 'branch', 'protected');
  git(reviewer, 'tag', 'v2');
  const commit = git(author, 'rev-parse', 'HEAD');

  const authorApp = await launchWorkbench({
    args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('author-profile')}`],
    workspace: author,
  });
  try {
    const page = await workbenchPage(authorApp);
    await authorApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    await page.getByText('更多操作', { exact: true }).click();
    const push = page.getByRole('button', { name: '推送所选版本' });
    await expect(push).toBeDisabled();
    await pickVersion(page, 'candidate').check();
    await expect(page.getByRole('button', { name: '检出到编辑区' })).toHaveCount(0);
    await push.click();
    await expect(page.getByText('已推送所选版本。')).toBeVisible();
    expect(git(remote, 'rev-parse', 'refs/heads/candidate')).toBe(commit);
    expect(git(remote, 'tag', '--list')).toBe('');

    await pickVersion(page, 'v2').check();
    await push.click();
    await expect(page.getByText('已推送所选版本。')).toBeVisible();
    expect(git(remote, 'rev-parse', 'refs/tags/v2^{commit}')).toBe(commit);
    await page.getByRole('button', { name: '获取远端更新' }).click();
    await expect(page.getByText('已获取远端更新。')).toBeVisible();
    await expect(pickVersion(page, 'v2')).toBeVisible();
    await expect(pickVersion(page, 'origin/v2')).toHaveCount(0);

    const hook = path.join(remote, 'hooks', 'pre-receive');
    const rejection =
      'Protected branch: request write access from the repository maintainers before pushing. ' +
      'Additional policy context: '.repeat(12) +
      'Open a pull request for review.';
    await fs.writeFile(hook, `#!/bin/sh\nprintf '%s\\n' '${rejection}' >&2\nexit 1\n`, { mode: 0o700 });
    await pickVersion(page, 'protected').check();
    await push.click();
    const alert = page.getByRole('dialog', { name: '推送失败。' });
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(rejection);
    expect(await alert.locator('p').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await alert.getByRole('button', { name: '关闭' }).click();
    expect(git(remote, 'branch', '--list', 'protected')).toBe('');

    await fs.unlink(hook);
    git(author, 'push', 'origin', 'candidate:refs/heads/main');
    await pickVersion(page, 'main').check();
    await expect(page.getByRole('button', { name: '检出到编辑区' })).toBeVisible();
    await push.click();
    await expect(alert).toContainText('non-fast-forward');
    await alert.getByRole('button', { name: '关闭' }).click();
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(commit);
  } finally {
    await authorApp.close();
  }

  const workflow = path.join(reviewer, 'workflow.yaml');
  await fs.writeFile(workflow, 'workflow: staged\n');
  git(reviewer, 'add', 'workflow.yaml');
  await fs.writeFile(workflow, 'workflow: unstaged\n');
  const status = git(reviewer, 'status', '--porcelain');
  const reviewerApp = await launchWorkbench({
    args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('reviewer-profile')}`],
    workspace: reviewer,
  });
  try {
    const page = await workbenchPage(reviewerApp);
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    await page.getByRole('button', { name: '获取远端更新' }).click();
    await expect(page.getByText('已获取远端更新。')).toBeVisible();
    expect(git(reviewer, 'rev-parse', 'refs/tags/v2')).toBe(git(reviewer, 'rev-parse', 'HEAD'));
    expect(git(reviewer, 'status', '--porcelain')).toBe(status);
    expect(git(reviewer, 'show', ':workflow.yaml')).toBe('workflow: staged');
    expect(await fs.readFile(workflow, 'utf8')).toBe('workflow: unstaged\n');

    async function checkout(name: string): Promise<string> {
      await pickVersion(page, name).check();
      await expect(page.locator('.version-footer code')).toHaveAttribute('title', commit);
      await page.getByRole('button', { name: '检出到编辑区' }).click();
      await expect(page.getByRole('button', { name: '文件', exact: true })).toHaveAttribute('aria-current', 'page');
      const root = await page.evaluate(async () => (await window.workbench.getWorkspace())?.root);
      expect(root).toBeTruthy();
      return root!;
    }

    const workbench = page.getByRole('button', { name: '文件', exact: true });
    await workbench.click();
    await page.getByRole('button', { name: 'workflow.yaml', exact: true }).click();
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('workflow: unsaved');
    await expect(page.locator('.view-lines')).toContainText('workflow: unsaved');
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    const editor = page.getByRole('tab', { name: 'workflow.yaml', exact: true });
    await pickVersion(page, 'origin/candidate').check();
    await expect(editor).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: '检出到编辑区' })).toBeInViewport();
    await page.getByRole('button', { name: '获取远端更新' }).click();
    await expect(page.getByText('已获取远端更新。')).toBeVisible();
    await expect(editor).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: '查看详情', exact: true }).click();
    await expect(page.getByRole('tabpanel', { name: '版本详情' })).toContainText(commit);
    const comparison = page.locator('.git-commit-diff');
    await expect(comparison).toContainText('workflow: original');
    await expect(comparison).toContainText('workflow: candidate');
    await expect(comparison.getByRole('button')).toHaveCount(0);
    await page.getByRole('button', { name: '关闭 origin/candidate' }).click();
    await expect(editor).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.view-lines')).toContainText('workflow: unsaved');
    await page.getByRole('button', { name: '检出到编辑区' }).click();
    const checkoutError = page.getByRole('dialog', { name: '操作失败' });
    await expect(checkoutError).toContainText('请先保存或关闭有未保存改动的编辑器。');
    await checkoutError.getByRole('button', { name: '关闭' }).click();
    expect(await fs.readFile(workflow, 'utf8')).toBe('workflow: unstaged\n');

    await workbench.click();
    await expect(page.locator('.view-lines')).toContainText('workflow: unsaved');
    await page.getByRole('button', { name: '关闭 workflow.yaml', exact: true }).click();
    await page.getByRole('button', { name: '不保存', exact: true }).click();
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    const branchRoot = await checkout('origin/candidate');
    expect(branchRoot).not.toBe(await fs.realpath(reviewer));
    expect(git(branchRoot, 'rev-parse', 'HEAD')).toBe(commit);
    expect(await fs.readFile(path.join(branchRoot, 'workflow.yaml'), 'utf8')).toBe('workflow: candidate\n');
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    expect(await checkout('origin/v2')).toBe(branchRoot);
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    expect(await checkout(commit.slice(0, 12) + ' Candidate workflow')).toBe(branchRoot);
    await versions(page).click();
    await page.getByRole('button', { name: '版本历史', exact: true }).click();
    await page.getByText('更多操作', { exact: true }).click();
    const sha = page.getByRole('textbox', { name: '所选远端的完整提交 SHA' });
    const checkoutBySha = page.getByRole('button', { name: '按 SHA 检出' });
    await sha.fill(commit.slice(0, 12));
    await expect(checkoutBySha).toBeDisabled();
    await sha.fill(commit);
    await checkoutBySha.click();
    await expect(workbench).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(async () => (await window.workbench.getWorkspace())?.root)).toBe(branchRoot);
  } finally {
    await reviewerApp.close();
  }
});

test('pulls a matching branch, opens a new worktree and publishes without touching the original branch', async () => {
  const folder = test.info().outputPath('sync');
  await fs.mkdir(folder, { recursive: true });
  const repo = path.join(folder, 'work');
  const origin = path.join(folder, 'origin.git');
  git(folder, 'init', '--bare', '--initial-branch=main', origin);
  git(folder, 'clone', origin, repo);
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.org');
  const file = path.join(repo, 'workflow.yaml');
  await fs.writeFile(file, 'workflow: local\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'Initial');
  git(repo, 'push', 'origin', 'main');
  const other = path.join(folder, 'other');
  git(folder, 'clone', origin, other);
  await fs.writeFile(path.join(other, 'workflow.yaml'), 'workflow: remote\n');
  git(other, '-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '-am', 'Remote update');
  git(other, 'push', 'origin', 'main');
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
    workspace: repo,
  });
  try {
    const page = await workbenchPage(app);
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.locator('.file-list').getByRole('button', { name: 'workflow.yaml' }).click();
    await expect(page.locator('.monaco-editor')).toContainText('local');
    await versions(page).click();
    const nativeWindow = await app.browserWindow(page);
    const toolbar = page.locator('.version-toolbar');
    const geometry = () =>
      toolbar.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const refresh = element.querySelector('.version-refresh')!.getBoundingClientRect();
        const remote = element.querySelector('select')!.getBoundingClientRect();
        return [rect.width, refresh.top, rect.right - refresh.right, remote.top - refresh.top];
      });
    let baseline;
    for (const width of [1024, 1440]) {
      await nativeWindow.evaluate((window, w) => window.setSize(w, 720), width);
      await expect(toolbar).toBeVisible();
      baseline ??= await geometry();
      expect(baseline.slice(2)).toEqual([0, 0]);
      for (const name of ['版本历史', '团队实验', '变更']) {
        await page.getByRole('button', { name, exact: true }).click();
        await expect.poll(geometry).toEqual(baseline);
      }
      await page.screenshot({ path: test.info().outputPath('git-' + width + '.png'), scale: 'css' });
    }
    await page.getByRole('button', { name: '获取远端更新' }).click();
    await page.getByRole('button', { name: /拉取 ↓ 1/ }).click();
    await page.getByRole('dialog', { name: '拉取' }).getByRole('button', { name: '拉取' }).click();
    await expect(page.getByText('已完成拉取。')).toBeVisible();
    expect(await fs.readFile(file, 'utf8')).toBe('workflow: remote\n');
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await expect(page.locator('.monaco-editor')).toContainText('remote');
    await versions(page).click();
    await page.getByRole('button', { name: '切换分支' }).click();
    await page.getByPlaceholder('搜索或输入新分支名称').fill('feat/new');
    await page.getByRole('button', { name: '从 HEAD 新建并打开' }).click();
    await expect(page.locator('.versions-content')).toHaveCount(0);
    await versions(page).click();
    await expect(page.locator('.git-head')).toContainText('feat/new');
    await page.getByRole('button', { name: /推送 ↑/ }).click();
    await page.getByRole('dialog', { name: '推送' }).getByRole('button', { name: '推送' }).click();
    await expect(page.getByText('已推送所选版本。')).toBeVisible();
    expect(git(origin, 'rev-parse', 'feat/new')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(git(repo, 'branch', '--show-current')).toBe('main');
  } finally {
    await app.close();
  }
});
