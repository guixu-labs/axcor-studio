import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchWorkbench, workbenchPage } from './launch';

test('compares experiments with matching rules, different inputs, changed weights and missing evidence', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'comparison-')));
  const workspace = path.join(root, 'project');
  const reports = path.join(root, 'run-evidence');
  await fs.mkdir(workspace);
  await fs.mkdir(reports);
  for (const [index, runId] of ['base', 'next', 'weights', 'missing'].entries()) {
    const runCreatedAt = '2026-01-0' + (index + 1) + 'T00:00:00Z';
    const id = createHash('sha256')
      .update(JSON.stringify([workspace, runId, runCreatedAt]))
      .digest('hex');
    const total = index ? 84 : 78;
    await fs.writeFile(
      path.join(reports, id + '.json'),
      JSON.stringify({
        runId,
        runCreatedAt,
        workspaceRoot: workspace,
        baselineAt: runCreatedAt,
        state: 'ready',
        sourceCommit: 'a'.repeat(40),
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
    const pick = (id: string) => page.getByRole('checkbox', { name: new RegExp(id) });
    await pick('base').check({ timeout: 5000 });
    const compare = page.getByRole('button', { name: /对比实验/ });
    await expect(compare).toBeDisabled();
    const dialog = page.getByRole('dialog', { name: '对比实验' });
    for (const id of ['next', 'weights', 'missing']) {
      await pick(id).check();
      await compare.click();
      await expect(dialog).toContainText('自主性');
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

      await expect(dialog).toContainText('1234 ms');
      await expect(dialog).toContainText('900 Token');
      if (id === 'next') {
        await expect(dialog).toContainText('总分差（B − A） +6');
        await expect(dialog).toContainText('输入不同');
        await expect(dialog).toContainText('文件差异不同');
      } else {
        await expect(dialog).not.toContainText('总分差');
        await expect(dialog).toContainText(id === 'weights' ? '实际权重不同' : '未保存产物清单');
      }
      await dialog
        .getByRole('button', { name: '查看产物' })
        .nth(id === 'next' ? 1 : 0)
        .click();
      await expect(page.getByRole('tabpanel').filter({ hasText: id === 'next' ? 'next' : 'base' })).toContainText(
        'file.txt',
      );
      await pick(id).uncheck();
    }
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
