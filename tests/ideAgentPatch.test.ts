import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { workflowPatch } from '../src/main/ideAgentPatch';
import type { PatchReview } from '../src/shared/ideAgent';

const source = '# local note\nworkflow: demo\nnodes:\n  - id: build\n    command: echo private\n  - id: old\n';
function fixture(text = source) {
  const previews: PatchReview[] = [];
  const tool = workflowPatch({ id: 'request', prompt: 'edit', source: text, workflow: 'a.yaml' }, p =>
    previews.push(p),
  );
  return {
    previews,
    run: (edits: unknown) => tool.execute({ changes: JSON.stringify(edits) }, new AbortController().signal),
  };
}
test('proposes a single atomic batch, keeping YAML and diff out of the model reply', async () => {
  const { run, previews } = fixture(source.replaceAll('\n', '\r\n'));
  const edits = [
    { op: 'remove', id: 'old' },
    { op: 'update', id: 'build', fields: { depends_on: ['init'] } },
    { op: 'add', id: 'init', fields: { task_type: 'bash', command: 'echo init' } },
  ];
  const reply = await run(edits);
  assert.match(String(reply), /prepared/);
  assert.doesNotMatch(String(reply), /private|local note/);
  await run(edits);
  assert.equal(previews.length, 1);
  const { next, diff, actions } = previews[0];
  assert.equal(actions.length, 3);
  assert.deepEqual(actions[1].added, ['init']);
  assert.match(next, /# local note\r\n/);
  assert.match(diff, /\+.*init/);
  assert.deepEqual(parse(next).nodes, [
    { id: 'build', command: 'echo private', depends_on: ['init'] },
    { id: 'init', task_type: 'bash', command: 'echo init' },
  ]);
});
test('rejects unsafe or invalid changes without a partial preview', async () => {
  const { run, previews } = fixture();
  for (const edits of [
    [{ op: 'add', id: 'build', fields: { command: 'no' } }],
    [{ op: 'update', id: 'build', fields: { depends_on: ['build'] } }],
    [
      { op: 'update', id: 'build', fields: { depends_on: ['old'] } },
      { op: 'remove', id: 'old' },
    ],
    [{ op: 'update', id: 'build', fields: { command: 'echo private' } }],
    [{ op: 'update', id: 'build', fields: { id: 'rename' } }],
    [{ op: 'remove', id: 'unknown' }],
    [
      { op: 'remove', id: 'old' },
      { op: 'remove', id: 'build' },
    ],
  ])
    assert.match(String(await run(edits)), /No preview/);
  assert.equal(previews.length, 0);
  const anchored = fixture(source.replace('id: build', 'id: &name build'));
  await anchored.run([{ op: 'remove', id: 'old' }]);
  assert.equal(anchored.previews.length, 0);
});

test('reports removed edges and actionable validation errors', async () => {
  const { run, previews } = fixture(source.replace('id: old', 'id: old\n    depends_on: [build]'));
  assert.match(String(await run([{ op: 'remove', id: 'build' }])), /unknown dependency/);
  await run([{ op: 'update', id: 'old', fields: { depends_on: [] } }]);
  assert.deepEqual(previews[0].actions[0].removed, ['build']);
});
