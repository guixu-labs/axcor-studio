import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../../src/workflowCheckout';
import { projectIdentity } from '../../src/experimentProject';
import { launchWorkbench, workbenchPage } from './launch';

test('compares experiments with matching rules, different inputs, changed weights and missing evidence', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'comparison-')));
  const workspace = path.join(root, 'project');
  const reports = path.join(root, 'run-evidence');
  await fs.mkdir(workspace);
  await fs.mkdir(reports);
  const repo = (...args: string[]) => git(workspace, args);
  await repo('init', '-q');
  const project = await projectIdentity(workspace);
  await fs.writeFile(path.join(workspace, 'file.txt'), 'origin');
  await repo('add', 'file.txt');
  for (const [index, runId] of ['base', 'next', 'weights', 'missing'].entries()) {
    if (index < 2) {
      await fs.writeFile(path.join(workspace, 'graph.yaml'), runId);
      await repo('add', 'graph.yaml');
      await repo('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', runId);
    }
    const sourceCommit = await repo('rev-parse', 'HEAD');
    await fs.writeFile(path.join(workspace, 'file.txt'), runId);
    await fs.writeFile(path.join(workspace, 'metrics.json'), JSON.stringify({ runId }));
    await repo('add', 'file.txt', 'metrics.json');
    const snapshotTree = await repo('write-tree');
    await repo('restore', '--staged', 'file.txt', 'metrics.json');
    const runCreatedAt = '2026-01-0' + (index + 1) + 'T00:00:00Z';
    const id = createHash('sha256')
      .update(JSON.stringify([workspace, runId, runCreatedAt, project]))
      .digest('hex');
    const total = index ? 84 : 78;
    await fs.writeFile(
      path.join(reports, id + '.json'),
      JSON.stringify({
        runId,
        workflowPath: 'graph.yaml',
        outcome: 'completed',
        runCreatedAt,
        workspaceRoot: workspace,
        baselineAt: runCreatedAt,
        state: 'ready',
        sourceCommit,
        projectIdentity: project,
        snapshotTree: index < 2 ? snapshotTree : undefined,
        changes: index === 3 ? undefined : [{ path: 'file.txt', kind: 'modified', diff: '+' + runId }],
        test: { status: 'not-run', reason: 'unconfigured' },
        scoreSnapshot:
          index === 3
            ? undefined
            : {
                runId,
                runCreatedAt,
                total,
                scoredAt: runCreatedAt,
                review: 'none',
                inputHash: (index ? 'a' : 'b').repeat(64),
                models: ['test'],
                durationMs: 1234,
                totalTokens: 900,
                dimensions: Array.from({ length: 6 }, (_, i) => ({
                  id: 'D' + (i + 1),
                  status: 'scored',
                  score: total,
                })),
                config: {
                  insightVersion: '1',
                  scorerVersion: '2',
                  ruleItemVersion: 3,
                  definitionsHash: 'c'.repeat(64),
                  weights: index === 2 ? { D4: 1 } : { D2: 1 },
                },
              },
      }),
    );
  }
  const app = await launchWorkbench({ workspace, env: { ...process.env, AXCOR_STUDIO_USER_DATA: root } });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    await page.getByRole('button', { name: '实验', exact: true }).click();
    const pick = (id: string) =>
      page.locator('.directory-scroll tbody tr').filter({ hasText: id }).getByRole('checkbox');
    await pick('base').check({ timeout: 5000 });
    const compare = page.getByRole('button', { name: /^对比实验/ });
    await expect(compare).toHaveCount(0);
    const dialog = page.getByRole('tabpanel', { name: '对比实验' });
    for (const id of ['next', 'weights', 'missing']) {
      await pick(id).check();
      await compare.click();
      await expect(dialog).toContainText('自主性');
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

      await expect(dialog).toContainText('1234 ms');
      await expect(dialog).toContainText('900 Token');
      const total = dialog
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: '总分', exact: true }) })
        .getByRole('cell')
        .last();
      await expect(dialog.locator('.comparison-page > header + nav')).toBeVisible();
      if (id === 'next') {
        await expect(total).toHaveText('+6');
        await expect(dialog.getByRole('row').filter({ hasText: '运行参数' })).toHaveAttribute(
          'data-state',
          'changed',
        );
        await expect(dialog).not.toContainText('运行 ID');
        await expect(total).toHaveAttribute('title', /运行参数不同，分差仅供参考/);
        await expect(dialog).not.toContainText('仅供参考');
        const swap = dialog.getByRole('button', { name: '交换顺序' });
        await swap.click();
        await expect(total).toHaveText('-6');
        await swap.click();
        await dialog.getByRole('button', { name: '工作流', exact: true }).click();
        await dialog.getByRole('button', { name: /graph.yaml/ }).click();
        const preview = page.getByRole('dialog', { name: 'graph.yaml' });
        await expect(preview.getByRole('columnheader')).toHaveText(['A', 'B']);
        await expect(preview).toContainText('base');
        await expect(preview).toContainText('next');
        await page.keyboard.press('Escape');
        await dialog.getByRole('button', { name: '产物', exact: true }).click();
        await dialog.getByRole('button', { name: /file.txt/ }).click();
        await expect(page.getByRole('dialog', { name: 'file.txt' })).toContainText('next');
        await page.keyboard.press('Escape');
        await dialog.getByRole('button', { name: /metrics.json/ }).click();
        await page.getByText('JSON 结构预览').click();
        await expect(page.locator('.json-preview pre')).toHaveCount(2);
        await page.keyboard.press('Escape');
        await dialog.getByRole('button', { name: '指标', exact: true }).click();
        const filter = dialog.getByRole('checkbox', { name: '仅看差异' });
        await expect(dialog.locator('tr[data-state="equal"]').first()).toBeVisible();
        await filter.check();
        await expect(dialog.locator('tr[data-state="equal"]')).toHaveCount(0);
        await expect(dialog.getByRole('row').filter({ hasText: 'file.txt' })).toHaveAttribute(
          'data-state',
          'changed',
        );
        await expect(dialog).toContainText('文件差异不同');
      } else {
        await expect(total).toHaveText('不可比');
        await expect(total).toHaveAttribute('title', id === 'missing' ? /缺少评分/ : /评分标准/);
        await expect(
          dialog.locator(id === 'weights' ? 'tr[data-state="changed"]' : 'tr[data-state="uncertain"]').filter({
            hasText: id === 'weights' ? '实际权重' : '未保存产物清单',
          }),
        ).toHaveCount(id === 'weights' ? 2 : 1);
      }
      const side = dialog.locator('thead summary').nth(id === 'next' ? 1 : 0);
      await expect(side).not.toContainText('graph.yaml');
      const action = dialog.getByRole('button', { name: '查看产物' });
      await expect(action).toHaveCount(0);
      await side.click();
      await expect(action).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(action).toHaveCount(0);
      await side.click();
      await action.click();
      await expect(page.getByRole('tabpanel').filter({ hasText: id === 'next' ? 'next' : 'base' })).toContainText(
        'file.txt',
      );
      await page.getByRole('tab', { name: '实验列表' }).click();
      await pick(id).uncheck();
    }
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
