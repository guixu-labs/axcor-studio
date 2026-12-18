import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchWorkbench, workbenchPage } from './launch';

async function visit(run: (page: Page, root: string) => Promise<void>, files: Record<string, string> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-home-'));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
    workspace: root,
  });
  try {
    const page = await workbenchPage(app);
    page.setDefaultTimeout(5000);
    await expect(button(page, '文件')).toHaveAttribute('aria-current', 'page');
    await run(page, root);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}
function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}
test('library finds nested workflows, separates document formats and remembers search and favorites', async () => {
  await visit(
    async (page, root) => {
      await button(page, '工作流').click();
      await page.getByTitle('打开工作流').click();
      const picker = page.getByRole('dialog', { name: '打开工作流' });
      await picker.getByRole('button', { name: /nested\/train.yml/ }).click();
      await expect(page.getByRole('tab', { name: 'train.yml' })).toBeVisible();
      await button(page, '工作流').click();
      const library = page.locator('.wl-library');
      await expect(library.locator('.wl-row')).toHaveCount(3);
      await library.getByLabel('搜索工作流').fill('nested');
      await expect(library.locator('.wl-row')).toHaveCount(1);
      await library.getByTitle('收藏 nested/train.yml').click();
      await library.getByTitle('运行配置 · nested/train.yml').click();
      await expect(page.getByLabel('运行文件', { exact: true })).toHaveValue(path.join(root, 'nested/train.yml'));
      await button(page, '工作流').click();
      await expect(library.getByLabel('搜索工作流')).toHaveValue('nested');
      await library.getByTitle('复制 nested/train.yml').click();
      await button(page, '复制并编辑').click();
      await expect(page.getByRole('tab', { name: 'train-copy.yaml' })).toBeVisible();
      expect(await readFile(path.join(root, 'train-copy.yaml'), 'utf8')).toBe('workflow: Train');
      await page.reload();
      await button(page, '工作流').click();
      await expect(library.getByTitle('取消收藏 nested/train.yml')).toBeVisible();
    },
    {
      'nested/train.yml': 'workflow: Train',
      'report.workflow.py': 'print(1)',
      'read.workflow.md': '# text',
      'README.md': '# ignored',
      'run.py': 'pass',
    },
  );
});
test('Graph and Agent follow the chosen entry even when another file was edited', async () => {
  await visit(
    async (page, root) => {
      await button(page, 'a.yaml').click();
      await button(page, 'Agent').click();
      const context = page.locator('.agent-target');
      await expect(context).toHaveText('工作流 · a.yaml');
      await button(page, '工作流').click();
      await page.getByTitle('运行配置 · b.yml').click();
      const program = page.getByLabel('运行文件', { exact: true });
      await expect(program).toHaveValue(path.join(root, 'b.yml'));
      await expect(context).not.toContainText('a.yaml');
      await expect(button(page, '设置运行参数')).toHaveCount(0);
      await program.fill('./a.yaml');
      await expect(context).toHaveText('工作流 · a.yaml');
      await button(page, '设置运行参数').click();
      await expect(program).toHaveValue('./a.yaml');
    },
    { 'a.yaml': 'workflow: A', 'b.yml': 'workflow: B' },
  );
});
test('Graph excludes text and Python workflows even for typed paths', async () => {
  await visit(
    async page => {
      await button(page, 'x.workflow.py').click();
      await button(page, '运行配置').click();
      const program = page.getByLabel('运行文件', { exact: true });
      await expect(program).toHaveAttribute('placeholder', '');
      for (const name of ['x.workflow.py', 'notes.workflow.md']) {
        await program.fill(name);
        await button(page, '核对运行配置').click();
        const error = page.getByRole('dialog', { name: '无法启动运行' });
        await expect(error).toContainText('请选择 YAML 文件');
        await page.keyboard.press('Escape');
        await expect(error).toBeHidden();
        await expect(program).toHaveValue(name);
      }
    },
    { 'x.workflow.py': 'print(1)', 'notes.workflow.md': 'hello' },
  );
});
