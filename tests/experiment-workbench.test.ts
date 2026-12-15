import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactKind, readArtifactRules, deliverables } from '../src/renderer/workbench/artifacts';
import { localSummary } from '../src/renderer/workbench/linkedExperiments';
import { rememberRun, recipeFor } from '../src/renderer/workbench/replay';
import type { Run } from '../src/shared/protocol';

test('output classification respects declarations, exclusions, deletions and directory boundaries', () => {
  const rules = readArtifactRules('artifacts: {include: ["build/**/*.json"], exclude: ["build/tmp/**"]}');
  const files = ['build/out.json', 'build/x/a.json', 'build/tmp/a.json', 'output/a', '.workflow/id/file'].map(
    path => ({ path, kind: 'added' }),
  );
  assert.equal(deliverables(files, rules), 2);
  assert.equal(deliverables(files), 1);
  assert.equal(deliverables([{ path: 'output/old', kind: 'deleted' }]), 0);
  assert.equal(artifactKind(files[4]), 'internal');
  assert.equal(deliverables(files, { include: ['build/*.json'], exclude: [] }), 1);
});

test('link caches omit file details and replay persists only non-sensitive settings', () => {
  const record = {
    runId: 'run',
    runCreatedAt: 'date',
    experimentId: 'abc',
    baselineAt: 'date',
    workspaceRoot: 'private/root',
    state: 'ready' as const,
    changes: [{ path: 'private/file', kind: 'added' as const, diff: '+private' }],
    standaloneLogs: [{ path: 'private.log', content: 'private' }],
  };
  assert.doesNotMatch(JSON.stringify(localSummary(record)), /private/);
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { getItem: data.get.bind(data), setItem: data.set.bind(data) } },
  });
  try {
    rememberRun({ id: 'run', createdAt: 'date' } as Run, {
      workflowId: 'graph',
      workspaceId: 'ws',
      runtime: 'workflow',
      params: { variables: 'private', starting_prompt: 'private', model: 'demo' },
    });
    assert.equal(recipeFor('ws', record).draft?.params?.starting_prompt, 'private');
    assert.equal(recipeFor('ws', record).recipe?.model, 'demo');
    assert.equal(recipeFor('other', record).draft, undefined);
    assert.doesNotMatch(JSON.stringify([...data]), /private/);
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
  }
});
