import { execFileSync } from 'node:child_process';
import sample from '../fixtures/workflowScore.json';
import { parseWorkflowScore, snapshotWorkflowScore } from '../../src/observability/workflowScore';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, realpath, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { projectIdentity } from '../../src/experimentProject';
import { git } from '../../src/workflowCheckout';
import { launchWorkbench, workbenchPage } from './launch';

function scoreExport(runId: string) {
  return {
    ...sample,
    run: { ...sample.run, runId },
    scorecard: {
      ...sample.scorecard,
      subject: { kind: 'run', id: runId },
      framework: { ...sample.scorecard.framework, totalScore: 0.86 },
      context: { ...sample.scorecard.context, models: ['private-model'], totalTokens: 175 },
      review: null,
    },
  };
}

test('Agent compares an approved run with a frozen control after Insight import', async () => {
  const root = test.info().outputPath('profile');
  await mkdir(root + '/run-evidence', { recursive: true });
  await mkdir(root + '/project');
  const workspace = await realpath(root + '/project');
  await git(workspace, ['init', '-q']);
  const project = await projectIdentity(workspace);
  const graph = 'workflow: smoke\nnodes: [{ id: build, task_type: bash, command: make }]';
  await writeFile(workspace + '/a.yaml', graph);
  await git(workspace, ['add', 'a.yaml']);
  await git(workspace, ['-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Initial']);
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
          ...snapshotWorkflowScore(parseWorkflowScore(scoreExport(runId), runId, 2), {
            run_id: runId,
            created_at: runCreatedAt,
            finished_at: runCreatedAt,
            params: {},
          }),
          total: 80 + i,
          totalTokens: 100 * i,
          durationMs: 500 * i,
        },
      }),
    );
  }
  const replies: string[] = [];
  const posts: { work_dir: string }[] = [];
  const runId = 'checked-3',
    runCreatedAt = '2026-01-03T00:00:00Z';
  const id = createHash('sha256')
    .update(JSON.stringify([workspace, runId, runCreatedAt, project]))
    .digest('hex');
  const prior = JSON.parse(await readFile(root + '/run-evidence/' + ids[1] + '.json', 'utf8'));
  const members = ['test', 'build'].map(name => ({ kind: 'session', id: 's_' + name, sessionId: 'native-' + name }));
  let dirPath = '';
  let imports = 0;
  let completed = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    if (req.url?.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/v1/runs') {
        posts.push(JSON.parse(body));
        return res.end(JSON.stringify({ run_id: runId }));
      }
      const send = (data: unknown) => res.end(JSON.stringify(data));
      const exportPath = '/api/v1/runs/' + runId + '/export';
      if (req.url === exportPath) return send({ task_id: 'task' });
      if (req.url === exportPath + '/task') return send({ status: 'done' });
      if (req.url === exportPath + '/task/download') {
        const manifest = {
          startedAt: runCreatedAt,
          id: runId,
          kind: 'workflow',
          data: { members, exportDataComplete: true },
        };
        return res.end(
          execFileSync('python3', [
            '-c',
            `import sys,zipfile
with zipfile.ZipFile(sys.stdout.buffer,'w') as z:
  z.writestr('workflow.json',sys.argv[1])
  for name in ('native-test','native-build'):
    z.writestr(f'sessions/{name}.native/{name}.jsonl','fixture')`,
            JSON.stringify(manifest),
          ]),
        );
      }
      if (req.url === '/api/ingest/import-bundle') {
        imports++;
        dirPath = JSON.parse(body).dirPath;
        return send({ ok: true, jobId: 'job', runId });
      }
      if (req.url === '/api/ingest/import-bundle/status?jobId=job')
        return send({
          job: {
            dirPath,
            jobId: 'job',
            step: 'done',
            runId,
            total: 2,
            imported: 2,
            existing: 0,
            failed: 0,
            missingFile: 0,
          },
        });
      if (req.url === '/api/observe/run/' + runId + '/score-export') return send(scoreExport(runId));
      if (req.url === '/api/observe/run/' + runId)
        return send({
          run: { runId, kind: 'run', import: { sourceDir: dirPath } },
          viewModel: {
            runId,
            nodes: members.map(m => ({
              pendingMembers: [],
              attempts: [
                {
                  executeMember: {
                    ...m,
                    memberId: m.id,
                    session: { taskId: m.sessionId, turns: 2 },
                  },
                },
              ],
            })),
          },
        });
      if (req.url === '/api/observe/data?pageSize=1') return send({ items: [] });
      const runs = posts.map(post => ({
        run_id: runId,
        kind: 'workflow',
        created_at: runCreatedAt,
        format: 'graph-yaml@1',
        params: {},
        finished_at: '2026-01-03T00:00:00.800Z',
        status: completed ? 'completed' : 'running',
        work_dir: post.work_dir,
      }));
      if (req.url === '/api/v1/runs') return res.end(JSON.stringify({ runs }));
      if (req.url === '/api/v1/runs/' + runId)
        return res.end(JSON.stringify({ run: runs[0], sessions: members.map(m => ({ session_id: m.id.slice(2) })) }));
      if (req.url === '/api/v1/auth/status') return res.end(JSON.stringify({ providers: [] }));
      return res.end('[]');
    }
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
    let call: [string, object] | undefined = calls[replies.length];
    if (input.tool_choice) call = ['ping', {}];
    else if (last.role === 'user' && last.content === '运行并验证优化')
      call = ['verify_workflow_optimization', { before: ids[1] }];
    else if (last.role === 'user' && last.content === '对比个人基线') call = ['get_workflow_baseline', {}];
    else if (last.role === 'tool' && replies.length === 6)
      call = ['compare_workflow_experiments', { before: 'baseline', after: ids[0] }];
    else if (last.role === 'user' && last.content === '运行并验证个人基线')
      call = ['verify_workflow_optimization', { before: 'baseline' }];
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
  const app = await launchWorkbench({
    workspace,
    insightPort: address.port,
    executionUrl: 'http://127.0.0.1:' + address.port,
    env: { ...process.env, AXCOR_STUDIO_USER_DATA: root },
  });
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
    expect(JSON.parse(replies[0]).experiments[0].eligible_control).toBe(true);
    expect(JSON.parse(replies[0]).experiments[0].experiment_id).toBe(ids[1]);
    expect(JSON.parse(replies[1]).after_minus_before).toEqual({ score: 1, duration_ms: 500, tokens: 100 });
    expect(replies.join('')).not.toMatch(/private-artifact|private-model/);
    await button('放弃修改').click();
    expect(await readFile(workspace + '/a.yaml', 'utf8')).toBe(graph);
    const request = async (prompt = '运行并验证优化') => {
      await page.getByLabel('询问 Agent').fill(prompt);
      await button('发送').click();
      await expect(log.locator('.start-review')).toContainText('对照实验');
      await expect(log.locator('.start-review')).toContainText('评分 82');
      await expect(log.locator('.start-review')).toContainText('Insight');
    };
    await request();
    await button('拒绝').click();
    await expect(button('发送')).toBeVisible();
    expect(posts).toHaveLength(0);
    await button('实验').click();
    const row = page.locator('.directory-scroll tbody tr').filter({ hasText: 'build-2' });
    await row.getByRole('checkbox').check();
    await button('设为基线').click();
    await button('关闭 实验列表').click();
    await page.getByRole('tab', { name: 'a.yaml' }).click();
    if (!(await page.getByLabel('询问 Agent').isVisible())) await button('Agent').click();
    await writeFile(
      root + '/run-evidence/' + ids[1] + '.score',
      JSON.stringify({ ...prior.scoreSnapshot, total: 19 }),
    );
    await page.getByLabel('询问 Agent').fill('对比个人基线');
    await button('发送').click();
    await expect(log).toContainText('个人基线 · 82');
    await expect(log).toContainText('变化 · -1 · -500 ms · -100 Token');
    await expect(button('发送')).toBeVisible();
    await request('运行并验证个人基线');
    await expect(log.locator('.start-review')).toContainText('个人基线 · 冻结评分');
    await button('确认运行并对比').click();
    await expect(log).toContainText('等待运行完成');
    expect(posts).toHaveLength(1);
    expect(posts[0].work_dir).not.toBe(workspace);
    await expect(button('发送')).toBeVisible();
    await writeFile(
      root + '/run-evidence/' + ids[1] + '.score',
      JSON.stringify({ ...prior.scoreSnapshot, total: 10 }),
    );
    completed = true;
    await expect(log).toContainText('变化 · +4 · -200 ms · -25 Token', { timeout: 15000 });
    expect(posts).toHaveLength(1);
    expect(imports).toBe(1);
    expect(JSON.parse(await readFile(root + '/run-evidence/' + id + '.score', 'utf8')).total).toBe(86);
    expect(replies.at(-1)).toContain('pending');
    const promote = button('将候选设为个人基线');
    await promote.click();
    await expect(log).toContainText('82 → 86');
    await log.getByRole('button', { name: '取消', exact: true }).click();
    const storage = 'experiment-directory:v1:' + JSON.stringify(project);
    const prefs = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), storage);
    const key = JSON.stringify('a.yaml');
    expect((await prefs()).baselines[key].score.total).toBe(82);
    const file = root + '/run-evidence/' + id + '.score';
    const original = await readFile(file, 'utf8');
    await promote.click();
    await writeFile(file, JSON.stringify({ ...JSON.parse(original), total: 89 }));
    await button('确认更新基线').click();
    await expect(page.getByRole('dialog')).toContainText('个人基线或候选实验已变化');
    await page.keyboard.press('Escape');
    expect((await prefs()).baselines[key].score.total).toBe(82);
    await writeFile(file, original);
    const saved = await prefs();
    const changed = structuredClone(saved);
    changed.baselines[key].score.total = 84;
    const setPrefs = (value: string) => page.evaluate(([k, v]) => localStorage.setItem(k, v), [storage, value]);
    await promote.click();
    await setPrefs(JSON.stringify(changed));
    await button('确认更新基线').click();
    await expect(page.getByRole('dialog')).toContainText('个人基线或候选实验已变化');
    await page.keyboard.press('Escape');
    expect((await prefs()).baselines[key].score.total).toBe(84);
    await setPrefs(JSON.stringify(saved));
    await promote.click();
    await button('确认更新基线').click();
    await expect(log).toContainText('已更新个人基线');
    expect((await prefs()).history[key].map((item: { id: string }) => item.id)).toEqual([ids[1]]);
    expect((await prefs()).baselines[key].id).toBe(id);
    await page.getByLabel('询问 Agent').fill('对比个人基线');
    await button('发送').click();
    await expect(log).toContainText('个人基线 · 86');
    const history = page.getByRole('dialog', { name: '基线历史' });
    await button('基线历史').click();
    await expect(history).toContainText('当前基线 86');
    await history.getByRole('radio').check();
    const preview = history.getByRole('table', { name: '恢复预览' });
    await expect(preview.getByRole('cell')).toHaveText([
      '86',
      '82',
      '-4',
      '800',
      '1000',
      '+200',
      '175',
      '200',
      '+25',
    ]);
    await expect(history).toContainText('评分条件一致');
    await history.getByRole('button', { name: '取消' }).click();
    expect((await prefs()).baselines[key].id).toBe(id);
    await button('基线历史').click();
    await history.getByRole('radio').check();
    const promoted = await prefs();
    const concurrent = structuredClone(promoted);
    concurrent.baselines[key].score.total = 87;
    await setPrefs(JSON.stringify(concurrent));
    await button('确认恢复基线').click();
    await expect(page.getByRole('dialog')).toContainText('基线已变更');
    await page.keyboard.press('Escape');
    expect((await prefs()).baselines[key].score.total).toBe(87);
    await setPrefs(JSON.stringify(promoted));
    await button('基线历史').click();
    await history.getByRole('radio').check();
    await button('确认恢复基线').click();
    await expect(log).toContainText('已恢复 · 82');
    expect((await prefs()).history[key].at(-1).id).toBe(id);
    await page.getByLabel('询问 Agent').fill('对比个人基线');
    await button('发送').click();
    await expect(log.getByText('个人基线 · 82', { exact: true })).toHaveCount(2);
    expect(posts).toHaveLength(1);
    expect(replies.join('')).not.toContain('private-model');
  } finally {
    server.close();
    await app.close();
  }
});
