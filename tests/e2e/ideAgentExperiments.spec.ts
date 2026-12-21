import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, realpath, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { projectIdentity } from '../../src/experimentProject';
import { git } from '../../src/workflowCheckout';
import { launchWorkbench, workbenchPage } from './launch';

test('Agent compares local reports and offers a reviewable optimization without writing the YAML', async () => {
  const root = test.info().outputPath('profile');
  await mkdir(root + '/run-evidence', { recursive: true });
  await mkdir(root + '/project');
  const workspace = await realpath(root + '/project');
  await git(workspace, ['init', '-q']);
  const project = await projectIdentity(workspace);
  const graph = 'workflow: smoke\nnodes: [{ id: build, task_type: bash, command: make }]';
  await writeFile(workspace + '/a.yaml', graph);
  const ids: string[] = [];
  for (const i of [1, 2]) {
    const runId = 'build-' + i,
      runCreatedAt = '2026-01-0' + i + 'T00:00:00Z';
    const id = createHash('sha256')
      .update(JSON.stringify([workspace, runId, runCreatedAt, project]))
      .digest('hex');
    ids.push(id);
    await writeFile(
      root + '/run-evidence/' + id + '.json',
      JSON.stringify({
        runId,
        runCreatedAt,
        workflowPath: 'a.yaml',
        workspaceRoot: workspace,
        projectIdentity: project,
        state: 'ready',
        outcome: 'completed',
        baselineAt: runCreatedAt,
        changes: [{ kind: 'added', path: 'private-artifact' }],
        scoreSnapshot: {
          runId,
          runCreatedAt,
          scoredAt: runCreatedAt,
          total: 80 + i,
          review: 'none',
          models: ['private-model'],
          inputHash: 'a'.repeat(64),
          dimensions: [],
          totalTokens: 100 * i,
          durationMs: 500 * i,
          config: {
            insightVersion: '1',
            scorerVersion: '2',
            ruleItemVersion: 3,
            definitionsHash: 'b'.repeat(64),
            weights: { D1: 1 },
          },
        },
      }),
    );
  }
  const replies: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    if (last.role === 'tool') replies.push(last.content);
    const changes = JSON.stringify([{ op: 'update', id: 'build', fields: { command: 'make -j2' } }]);
    const calls: [string, object][] = [
      ['list_workflow_experiments', {}],
      ['compare_workflow_experiments', { before: ids[0], after: ids[1] }],
      ['get_current_workflow', {}],
      ['propose_workflow_patch', { changes }],
    ];
    const call = input.tool_choice ? ['ping', {}] : calls[replies.length];
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'call' + replies.length,
              function: { name: call[0], arguments: JSON.stringify(call[1]) },
            },
          ],
        }
      : { content: '请核对并行参数' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] }) +
        '\n\ndata: [DONE]\n\n',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const app = await launchWorkbench({ workspace, env: { ...process.env, AXCOR_STUDIO_USER_DATA: root } });
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Agent').click();
    await button('配置模型').click();
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();
    await button('文件').click();
    await button('a.yaml').click();
    await page.getByLabel('询问 Agent').fill('对比最近两次实验并建议降低构建耗时的修改');
    await button('发送').click();
    const log = page.getByRole('log', { name: 'Agent' });
    await expect(log).toContainText('对比实验 · 可直接比较');
    await expect(log).toContainText('评分 82 · 1000 ms · 200 Token');
    await expect(log).toContainText('变化 · +1 · +500 ms · +100 Token');
    await expect(button('应用到草稿')).toBeVisible();
    expect(JSON.parse(replies[0]).experiments[0].experiment_id).toBe(ids[1]);
    expect(JSON.parse(replies[1]).after_minus_before).toEqual({ score: 1, duration_ms: 500, tokens: 100 });
    expect(replies.join('')).not.toMatch(/private-artifact|private-model/);
    await button('放弃修改').click();
    expect(await readFile(workspace + '/a.yaml', 'utf8')).toBe(graph);
  } finally {
    server.close();
    await app.close();
  }
});
