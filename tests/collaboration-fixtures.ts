import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CollaborationTaskInput } from '../src/shared/collaboration';

export const input = (root: string): CollaborationTaskInput => ({
  type: 'interface_impact_analysis',
  title: 'Check interface compatibility',
  question: 'Which callers need changes?',
  deliverables: ['affected_call_sites', 'compatibility_tests'],
  requester: { principalId: 'user:a', agentId: 'agent:a' },
  collaborator: { principalId: 'user:b', agentId: 'agent:b', configId: 'remote-b' },
  source: { workspaceId: 'local:' + root, branch: 'feature/v2', commit: 'abc123', paths: ['src'] },
  scope: {
    dataClasses: ['source', 'test_result'],
    tools: ['search', 'read'],
    resultVisibility: 'task_participants',
    approval: 'single_dispatch_confirmation',
  },
  snapshot: {
    mode: 'controlled',
    paths: ['src'],
    maxFiles: 20,
    maxBytes: 100_000,
    retentionDays: 1,
    redaction: 'required',
  },
});

export async function temporaryWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-collaboration-'));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'src.ts'), 'const apiKey = "do-not-share";\nexport const value = 1;\n');
  await writeFile(path.join(root, 'build.yaml'), 'name: original\napi_key: do-not-share\n');
  await writeFile(path.join(root, '.env'), 'PASSWORD=do-not-share\n');
  return root;
}

export { rm };

export const draft = (root: string) => ({
  workspaceId: 'local:' + root,
  workflow: 'build.yaml',
  question: 'Which callers use submitTask?',
  endpoint: 'http://127.0.0.1:8710',
  agentId: 'agent-b',
  allowRead: false,
});
