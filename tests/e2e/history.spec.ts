import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { launchWorkbench, workbenchPage } from './launch';

test('history distinguishes loading, failure, retry and the first run', async () => {
  let mode = 'empty';
  let release: (() => void) | undefined;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/v1/runs') {
      if (mode === 'loading') {
        release = () => {
          res.statusCode = 503;
          res.end(JSON.stringify({ detail: 'try again' }));
        };
        return;
      }
      res.end(
        JSON.stringify({
          runs:
            mode === 'empty'
              ? []
              : [
                  {
                    run_id: '101',
                    label: 'train.yaml',
                    kind: 'workflow',
                    format: 'graph-yaml@1',
                    created_at: new Date().toISOString(),
                    status: 'completed',
                  },
                ],
        }),
      );
      return;
    }
    res.end(JSON.stringify([]));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const app = await launchWorkbench({
    executionUrl: 'http://127.0.0.1:' + address.port,
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    await expect(page.locator('.runs-panel')).toContainText('暂无运行记录');
    mode = 'loading';
    await page.getByRole('button', { name: '运行记录', exact: true }).click();
    const history = page.getByRole('region', { name: '运行记录' });
    await expect(history).toContainText('正在读取运行记录');
    await expect(history).not.toContainText('暂无运行记录');
    await expect.poll(() => !!release).toBe(true);
    release!();
    const dialog = page.getByRole('dialog', { name: '操作失败' });
    await dialog.getByRole('button', { name: '关闭' }).click();
    await expect(history).not.toContainText('暂无运行记录');
    mode = 'empty';
    await history.getByRole('button', { name: '重试' }).click();
    await expect(history).toContainText('暂无运行记录');
    mode = 'ready';
    await history.getByRole('button', { name: '刷新运行记录' }).click();
    await expect(history).toContainText('train.yaml');
    await expect(history).not.toContainText('暂无运行记录');
    await page.getByLabel('筛选运行类型').selectOption('session');
    await expect(history).toContainText('没有匹配的运行');
    await history.getByRole('button', { name: '清空筛选和搜索' }).click();
    await expect(history).toContainText('train.yaml');
  } finally {
    await app.close();
    server.close();
  }
});
