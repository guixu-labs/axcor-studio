import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileReader, relatedFiles } from '../src/main/ideAgentRelated';
import { workflowQueries } from '../src/main/ideAgentWorkflow';
import type { FileReview } from '../src/shared/ideAgent';

const signal = new AbortController().signal;
test('resolves static workflow and command references against their respective directories', () => {
  const workflow = 'flows/a.yaml';
  const node = {
    executor: 'reviewer',
    prompt_file: 'notes.md',
    command: 'python3 scripts/main.py --config=options.toml --check',
    acceptance: { script: 'bash scripts/check.sh' },
    config_file: '../config.json',
  };
  assert.deepEqual(relatedFiles(workflow, {}, node), [
    'flows/notes.md',
    'config.json',
    'agents/reviewer.md',
    'scripts/main.py',
    'options.toml',
    'scripts/check.sh',
  ]);
  assert.deepEqual(
    relatedFiles(workflow, { agents_dir: 'custom', work_dir: 'src' }, { executor: 'runner', command: './check.sh' }),
    ['flows/custom/runner.md', 'src/check.sh'],
  );
  for (const file of [
    '../../outside.md',
    '/etc/passwd',
    '~/.ssh/key.md',
    'C:/keys.md',
    '../.git/config.json',
    'a.exe',
    'credentials.json',
    'token.txt',
    '${PROMPT}.md',
    '../flows/a.yaml',
  ]) {
    assert.deepEqual(relatedFiles(workflow, {}, { prompt_file: file }), [], file);
  }
});

async function fixture(root: string, review: (event: FileReview) => void) {
  const request = {
    id: '1',
    prompt: 'inspect',
    workflow: 'a.yaml',
    source: 'workflow: test\nnodes: [{id: verify, prompt_file: note.md}]',
  };
  const reader = fileReader(
    { kind: 'local', id: 'ws', root },
    request,
    async () => assert.fail(),
    review,
    () => true,
  );
  const run = (file = 'note.md', line = '1', abort = signal) =>
    reader.tool.execute({ path: file, start_line: line }, abort).then(String);
  assert.match(await run(), /related_files/);
  await workflowQueries(request, reader.allowed)[0].execute({}, signal);
  assert.match(await run('other.md'), /related_files/);
  return { ...reader, run };
}
test('shares exactly the approved redacted snapshot with paging and a per-turn cap', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'note.md');
  await writeFile(file, 'first\npassword: hidden\n' + 'test\n'.repeat(61));
  const reader = await fixture(root, event => {
    assert.doesNotMatch(event.excerpt, /hidden/);
    reader.decide('wrong', false);
    reader.decide(event.token, true);
  });
  const result = JSON.parse(await reader.run());
  assert.equal(result.next_line, 61);
  assert.match(result.excerpt, /first/);
  assert.doesNotMatch(result.excerpt, /hidden/);
  assert.equal(JSON.parse(await reader.run('note.md', '61')).next_line, null);
  await reader.run();
  assert.match(await reader.run(), /limit/);
});
test('decline, invalidation and cancellation prevent disclosure', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'note.md'), 'local only');
  for (const action of ['decline', 'invalidate', 'abort']) {
    const controller = new AbortController();
    const reader = await fixture(root, event => {
      if (action === 'decline') reader.decide(event.token, false);
      if (action === 'invalidate') reader.invalidate();
      if (action === 'abort') controller.abort();
    });
    assert.equal(
      await reader.run('note.md', '1', controller.signal),
      action === 'decline' ? 'declined' : 'cancelled',
    );
  }
});
test('blocks binary, oversized, key and linked files before review', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'note.md');
  const other = path.join(root, 'other.md');
  await writeFile(other, 'other');
  let count = 0;
  for (const content of ['abc\u0000', 'x'.repeat(262145), '-----BEGIN RSA PRIVATE KEY-----', 'hard', 'soft']) {
    if (content === 'soft' && process.platform === 'win32') continue;
    if (content === 'hard') await link(other, file);
    else if (content === 'soft') await symlink(other, file);
    else await writeFile(file, content);
    const reader = await fixture(root, event => {
      count++;
      reader.decide(event.token, false);
    });
    await reader.run();
    await rm(file);
  }
  assert.equal(count, 0);
});

test('remote reads share the reviewed bytes, never a subsequent file version', async () => {
  const request = {
    id: 'req',
    prompt: 'inspect',
    workflow: 'a.yaml',
    source: 'workflow: demo\nnodes: [{id: run, command: bash build.sh}]',
  };
  let calls = 0;
  const reader = fileReader(
    {
      kind: 'ssh',
      id: 'remote',
      root: '/project',
      connected: true,
      config: { host: 'test', root: '/project', controllerPort: 18600, container: { id: 'one', name: 'demo' } },
    },
    request,
    async file => {
      assert.equal(file, 'build.sh');
      calls++;
      return calls === 1 ? 'approved' : 'changed';
    },
    review => reader.decide(review.token, true),
    () => true,
  );
  await workflowQueries(request, reader.allowed)[0].execute({}, signal);
  const result = await reader.tool.execute({ path: 'build.sh', start_line: '1' }, signal);
  assert.match(String(result), /approved/);
  assert.equal(calls, 1);
});
