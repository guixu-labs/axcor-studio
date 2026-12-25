import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CollaborationTask,
  CollaborationTaskEvent,
  CollaborationTaskInput,
  EvidenceSnapshot,
  ControlledSnapshotPolicy,
} from '../shared/collaboration';

const TASK_ID = /^[a-zA-Z0-9_-]+$/;
const SKIP_SEGMENTS = new Set(['.git', '.axcor', 'node_modules', 'dist', 'build', '.cache']);
const SENSITIVE_NAME = /(^|[._-])(env|pem|key|crt|p12|secret|token|credential)([._-]|$)|id_rsa/i;
const SENSITIVE_CONTENT =
  /(api[_-]?key|access[_-]?token|password|passwd|secret|private[_-]?key)\s*[:=]\s*(['"]?)[^\s'"\n]+\2/gi;

function safeTaskId(value: string): string {
  if (!TASK_ID.test(value)) throw new Error('Invalid collaboration task id.');
  return value;
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, file);
}

function hash(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function redactText(value: string): { value: string; redacted: boolean } {
  let redacted = false;
  const next = value.replace(SENSITIVE_CONTENT, (_match, key: string, quote: string) => {
    redacted = true;
    return key + '=' + quote + '[REDACTED]' + quote;
  });
  return { value: next, redacted };
}

function withinRoot(root: string, relativePath: string): string {
  const candidate = path.resolve(root, relativePath);
  const relative = path.relative(root, candidate);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Snapshot path is outside the selected workspace.');
  }
  return candidate;
}

function skipPath(relativePath: string): boolean {
  return relativePath.split(path.sep).some(segment => SKIP_SEGMENTS.has(segment));
}

async function collectFiles(root: string, input: string, output: string[]): Promise<void> {
  const absolute = withinRoot(root, input);
  const information = await lstat(absolute);
  const relative = path.relative(root, absolute);
  if (skipPath(relative)) return;
  if (information.isSymbolicLink()) throw new Error('Snapshot does not allow symbolic links: ' + relative);
  if (information.isFile()) {
    output.push(relative);
    return;
  }
  if (!information.isDirectory()) return;
  for (const entry of await readdir(absolute, { withFileTypes: true })) {
    await collectFiles(root, path.join(relative, entry.name), output);
  }
}

export class CollaborationTaskStore {
  readonly directory: string;
  private readonly tasksDirectory: string;

  constructor(private readonly workspaceRoot: string) {
    this.directory = path.join(workspaceRoot, '.axcor', 'collaboration');
    this.tasksDirectory = path.join(this.directory, 'tasks');
  }

  private taskDirectory(taskId: string): string {
    return path.join(this.tasksDirectory, safeTaskId(taskId));
  }

  private taskFile(taskId: string): string {
    return path.join(this.taskDirectory(taskId), 'task.json');
  }

  async create(input: CollaborationTaskInput): Promise<CollaborationTask> {
    await mkdir(this.tasksDirectory, { recursive: true, mode: 0o700 });
    const now = new Date().toISOString();
    const task: CollaborationTask = {
      ...input,
      id: 'collab_' + randomUUID(),
      protocolVersion: 1,
      status: 'awaiting_approval',
      conclusions: [],
      evidence: [],
      createdAt: now,
      updatedAt: now,
    };
    await mkdir(this.taskDirectory(task.id), { recursive: true, mode: 0o700 });
    await writeJsonAtomic(this.taskFile(task.id), task);
    await this.appendEvent(task.id, 'task.created', input.requester.agentId, { type: input.type });
    return task;
  }

  async get(taskId: string): Promise<CollaborationTask | undefined> {
    try {
      return JSON.parse(await readFile(this.taskFile(taskId), 'utf8')) as CollaborationTask;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async list(): Promise<CollaborationTask[]> {
    await mkdir(this.tasksDirectory, { recursive: true, mode: 0o700 });
    const entries = await readdir(this.tasksDirectory, { withFileTypes: true });
    const tasks: CollaborationTask[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !TASK_ID.test(entry.name)) continue;
      const task = await this.get(entry.name);
      if (task) tasks.push(task);
    }
    return tasks.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async update(taskId: string, update: (task: CollaborationTask) => CollaborationTask): Promise<CollaborationTask> {
    const current = await this.get(taskId);
    if (!current) throw new Error('Collaboration task not found: ' + taskId);
    const next = { ...update(current), updatedAt: new Date().toISOString() };
    await writeJsonAtomic(this.taskFile(taskId), next);
    return next;
  }

  async appendEvent(
    taskId: string,
    type: string,
    actor: string,
    detail?: Record<string, unknown>,
  ): Promise<CollaborationTaskEvent> {
    await mkdir(this.taskDirectory(taskId), { recursive: true, mode: 0o700 });
    const event: CollaborationTaskEvent = {
      id: 'event_' + randomUUID(),
      taskId: safeTaskId(taskId),
      type,
      at: new Date().toISOString(),
      actor,
      detail,
    };
    await writeFile(path.join(this.taskDirectory(taskId), 'events.jsonl'), JSON.stringify(event) + '\n', {
      encoding: 'utf8',
      flag: 'a',
      mode: 0o600,
    });
    return event;
  }

  async captureSnapshot(taskId: string, policy: ControlledSnapshotPolicy): Promise<EvidenceSnapshot> {
    const task = await this.get(taskId);
    if (!task) throw new Error('Collaboration task not found: ' + taskId);
    if (policy.mode !== 'controlled' || policy.redaction !== 'required')
      throw new Error('Unsupported snapshot policy.');
    if (policy.maxFiles <= 0 || policy.maxBytes <= 0) throw new Error('Snapshot limits must be positive.');
    const paths: string[] = [];
    for (const requested of policy.paths) await collectFiles(this.workspaceRoot, requested, paths);
    const unique = [...new Set(paths)].sort();
    if (unique.length > policy.maxFiles) throw new Error('Snapshot exceeds the file limit.');
    const snapshotId = 'snapshot_' + randomUUID();
    const directory = path.join(this.taskDirectory(taskId), 'evidence', 'snapshots', snapshotId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const files: EvidenceSnapshot['files'] = [];
    let totalBytes = 0;
    for (const relative of unique) {
      if (SENSITIVE_NAME.test(path.basename(relative))) continue;
      const source = withinRoot(this.workspaceRoot, relative);
      const original = await readFile(source);
      const binary = original.includes(0);
      const text = binary ? undefined : redactText(original.toString('utf8'));
      const content = text ? Buffer.from(text.value, 'utf8') : original;
      if (totalBytes + content.byteLength > policy.maxBytes) throw new Error('Snapshot exceeds the byte limit.');
      const target = path.join(directory, relative);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, content, { mode: 0o600 });
      totalBytes += content.byteLength;
      files.push({
        path: relative,
        bytes: content.byteLength,
        contentHash: hash(content),
        redacted: text?.redacted ?? false,
      });
    }
    const capturedAt = new Date();
    const expiresAt = new Date(capturedAt.getTime() + Math.max(1, policy.retentionDays) * 86_400_000);
    const manifest = {
      id: snapshotId,
      taskId,
      paths: policy.paths,
      files,
      totalBytes,
      capturedAt: capturedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    const snapshot: EvidenceSnapshot = { ...manifest, manifestHash: hash(JSON.stringify(manifest)) };
    await writeJsonAtomic(path.join(directory, 'manifest.json'), snapshot);
    await this.update(taskId, current => ({ ...current, snapshotId }));
    await this.appendEvent(taskId, 'snapshot.captured', task.requester.agentId, {
      snapshotId,
      files: files.length,
      totalBytes,
    });
    return snapshot;
  }
}
