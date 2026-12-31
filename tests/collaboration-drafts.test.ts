import assert from 'node:assert/strict';
import test from 'node:test';
import type { CollaborationTask } from '../src/shared/collaboration';
import { collaborationDraft, draftCandidates, draftCommand } from '../src/shared/collaborationDrafts';
import { input } from './collaboration-fixtures';

function result(): CollaborationTask {
  const base = input('/private-workspace');
  return {
    ...base,
    collaborator: { ...base.collaborator, projectId: 'checkout' },
    source: { ...base.source, workflowId: 'build.yaml' },
    protocolVersion: 2,
    interaction: 'clarify',
    id: 'collab_1234abcd-0000',
    status: 'completed',
    updatedAt: 'now',
    createdAt: 'then',
    delivery: { revision: 2, cancelling: false, manifestHash: '', expiresAt: '', receipt: 'secret-receipt' },
    conclusions: [
      {
        id: 'calls',
        type: 'fact',
        statement: 'One match',
        sourceAgent: 'b',
        createdAt: 'now',
        evidenceIds: ['site'],
      },
    ],
    evidence: [
      {
        id: 'site',
        sourceKind: 'file',
        sourceId: 'file',
        projectId: 'checkout',
        locator: 'main.py:2',
        versionRef: 'sha256:abcd',
        summary: 'private details',
        dataClass: 'source',
        capturedAt: 'now',
      },
    ],
  };
}

test('draft requests are explicit and scoped to one workflow and task number', () => {
  assert.deepEqual(draftCommand('帮我生成评审摘要 #1234ABCD'), { tests: false, prefix: '1234abcd' });
  assert.equal(draftCommand('Generate test checklist')?.tests, true);
  assert.equal(draftCommand('不要生成评审摘要'), undefined);
  const a = result();
  const b = { ...a, id: 'collab_5678abcd-0000' };
  const tasks = [a, b, { ...a, source: { ...a.source, workflowId: 'other.yaml' } }];
  assert.deepEqual(draftCandidates(tasks, 'build.yaml'), [a, b]);
  assert.deepEqual(draftCandidates(tasks, 'build.yaml', '5678abcd'), [b]);
  assert.deepEqual(draftCandidates(tasks, 'build.yaml', 'abcd1234'), []);
});

test('review uses only the referenced project locations and never treats analysis as approval', () => {
  const task = result();
  task.evidence.push({ ...task.evidence[0], id: 'extra', locator: 'extra.py:1' });
  const summary = collaborationDraft(task, false, false)!.body;
  assert.match(summary, /未征求负责人决定/);
  assert.match(summary, /main.py:2 · sha256:abcd/);
  assert.doesNotMatch(summary, /extra.py|private|secret-receipt/);
  for (const status of ['blocked', 'stale', 'waiting_human', 'failed', 'cancelled'] as const)
    assert.equal(collaborationDraft({ ...task, status }, true, false), undefined);
  task.evidence[0].projectId = 'different';
  assert.equal(collaborationDraft(task, false, false), undefined);
});

test('migration requires an explicit accepted decision and includes rollback and per-site checks', () => {
  const task = result();
  task.interaction = 'confirm_compatibility';
  assert.equal(collaborationDraft(task, true, true), undefined);
  task.followUps = [
    {
      id: 'owner',
      kind: 'compatibility',
      reason: 'signature',
      symbol: 'submit_task',
      revision: 2,
      askedAt: 'then',
      answer: { choice: 'migrate', text: 'next release', at: 'now' },
    },
  ];
  const { body, source } = collaborationDraft(task, true, true)!;
  assert.match(body, /rollback/);
  assert.match(source, /next release/);
  assert.match(body, /- \[ \] main.py:2/);
  task.followUps[0].answer!.choice = 'decline';
  assert.equal(collaborationDraft(task, true, true), undefined);
});
