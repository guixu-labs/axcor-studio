import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../src/workflowCheckout';
import { runAgentTurn } from '../src/main/ideAgentTurn';
import { workflowStart } from '../src/main/ideAgentStart';
import type { Workspace } from '../src/shared/workspace';
import type { CreateRunInput } from '../src/shared/protocol';
import type { AgentEvent, AgentRequest } from '../src/shared/ideAgent';

test('Studio consumes approval once for the displayed Git version without sending options to the model', async t => {
  const root = await mkdtemp(join(tmpdir(), 'start-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, ['init']);
  const source = 'workflow: smoke\nnodes: [{ id: verify, task_type: bash, command: echo ok }]';
  await writeFile(join(root, 'a.yaml'), source);
  await writeFile(join(root, 'invalid.yaml'), 'name: other');
  await git(root, ['add', '.']);
  await git(root, ['-c', 'user.name=test', '-c', 'user.email=test@example.test', 'commit', '-m', 'init']);
  const sha = await git(root, ['rev-parse', 'HEAD']);
  const request: AgentRequest = {
    id: 'turn',
    prompt: 'run',
    workflow: 'a.yaml',
    workspaceId: 'abc',
    start: {
      dirty: false,
      digest: createHash('sha256').update(source).digest('hex'),
      label: 'demo',
      testCommand: 'npm test https://example.com/health',
      params: { variables: JSON.stringify({ token: 'private', variables: 'private' }) },
      maxParallel: 3,
    },
  };
  const workspace: Workspace = { kind: 'local', root, id: 'abc' };
  const submitted: { input: CreateRunInput; commit: string }[] = [];
  async function turn(target: Workspace, decision: 'approve' | 'decline' | 'expire' | 'stop' = 'approve') {
    const controller = new AbortController();

    const events: AgentEvent[] = [];
    const start = workflowStart(
      target,
      request,
      event => {
        events.push(event);
        if (event.type === 'review') {
          if (decision === 'stop') controller.abort();
          if (decision === 'expire') start.invalidate();
          start.decide(event.token, decision === 'approve');
          start.decide(event.token, true);
        }
      },
      async (input, commit) => {
        submitted.push({ input, commit });
        return 'accepted';
      },
    );
    let first = true;
    const pending = runAgentTurn('run', {
      signal: controller.signal,
      current: () => true,
      tools: [],
      start: start.tool,
      emit: event => events.push(event),
      async *stream(messages) {
        assert.doesNotMatch(JSON.stringify(messages), /private|source|npm test/);
        if (first) {
          first = false;
          for (const id of ['one', 'two'])
            yield { type: 'tool', name: 'start_current_workflow', arguments: '{}', id };
        } else yield { type: 'text', text: 'ok' };
        yield { type: 'done' };
      },
    });

    if (decision === 'stop') await assert.rejects(pending, /cancelled/);
    else await pending;
    return JSON.stringify(events);
  }
  assert.match(
    await turn({ kind: 'ssh', root, id: 'abc', connected: true, config: { host: 'host', root, controllerPort: 1 } }),
    /仅支持本地/,
  );
  const fresh = join(root, 'fresh');
  await git(root, ['init', fresh]);
  assert.match(await turn({ ...workspace, root: fresh }), /首次提交/);
  await rm(fresh, { recursive: true });
  request.workflow = 'invalid.yaml';
  request.start!.digest = createHash('sha256').update('name: other').digest('hex');
  const invalid = await turn(workspace);
  assert.match(invalid, /Graph/);
  assert.match(invalid, /"state":"failed"/);
  assert.equal(submitted.length, 0);
  request.workflow = 'a.yaml';
  request.start!.digest = createHash('sha256').update(source).digest('hex');
  assert.match(await turn(workspace, 'decline'), /declined/);
  assert.match(await turn(workspace, 'expire'), /已失效/);
  await turn(workspace, 'stop');
  const options = request.start!;
  options.dirty = true;
  assert.match(await turn(workspace), /保存/);
  options.dirty = false;
  request.workflow = 'other.yaml';
  await writeFile(join(root, 'other.yaml'), 'source');
  assert.match(await turn(workspace), /加入 Git/);
  request.workflow = 'a.yaml';
  assert.match(await turn(workspace), /stash/);
  await rm(join(root, 'other.yaml'));
  assert.equal(submitted.length, 0);
  const events = await turn(workspace);
  assert.deepEqual(
    submitted.map(item => item.commit),
    [sha],
  );
  assert.equal(submitted[0].input.programPath, 'a.yaml');
  assert.equal(submitted[0].input.params?.variables, options.params.variables);
  assert.doesNotMatch(events, /private/);
  assert.ok(events.includes('npm test https://example.com/health'));
});
