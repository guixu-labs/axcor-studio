import assert from 'node:assert/strict';
import test from 'node:test';
import { editorLanguage } from '../src/renderer/components/editorLanguage';

test('the editor and status bar use the final filename extension, ignoring case', () => {
  for (const name of ['run.yaml', 'run.yml', 'dir.with.dots/task.YaML', 'session.REVIEW.YML']) {
    assert.deepEqual(editorLanguage(name), { id: 'yaml', label: 'YAML' });
  }
  assert.deepEqual(editorLanguage('docs/run.yaml.MD'), { id: 'markdown', label: 'Markdown' });
  assert.deepEqual(editorLanguage('run.yaml/README'), { id: 'plaintext', label: 'Plain Text' });
  assert.deepEqual(editorLanguage('ops/matmul.cpp'), { id: 'cpp', label: 'C++' });
});
