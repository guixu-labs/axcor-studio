import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionDefaults } from '../src/renderer/sessionDefaults';

test('session defaults leave optional values unset without a project file', () => {
  const defaults = sessionDefaults('');
  assert.equal(defaults.runtime, 'claude_sdk');
  assert.equal(defaults.reviewerEnabled, false);
  assert.equal(defaults.cli_wrapper, '');
  assert.equal(defaults.maxIterations, '');
  assert.equal(defaults.evaluator, undefined);
  assert.equal(defaults.reviewer_thinking_mode, undefined);
});

test('explicit reviewer mode takes priority over legacy thinking_enabled', () => {
  assert.equal(sessionDefaults('reviewer: {thinking_enabled: false}').reviewer_thinking_mode, 'disabled');
  const values = sessionDefaults('reviewer: {thinking_enabled: true, thinking_mode: adaptive}');
  assert.equal(values.reviewer_thinking_mode, 'adaptive');
});

test('rejects broken YAML without quoting source lines in errors', () => {
  assert.throws(
    () => sessionDefaults('model: [private-value'),
    error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /private-value/);
      return true;
    },
  );
  assert.throws(() => sessionDefaults('loop: [1, 2]'), /mapping/);
});
