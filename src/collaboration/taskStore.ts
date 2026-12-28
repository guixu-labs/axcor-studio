import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { localText } from '../main/ideAgentRelated';
import { display } from '../main/ideAgentDisplay';
import { COLLABORATION_PROTOCOL_VERSION } from '../shared/collaboration';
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

function safeTaskId(value: string): string {
  if (typeof value !== 'string' || !TASK_ID.test(value)) throw new Error('Invalid collaboration task id.');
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

async function checkLocal(file: string) {
  if ((await realpath(file)) !== file || (await lstat(file)).isSymbolicLink())
    throw Error('Collaboration does not allow symbolic links.');
}

async function ensureDirectory(base: string, ...parts: string[]) {
  for (const part of parts) {
    base = path.join(base, part);
    await mkdir(base, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    await checkLocal(base);
  }
  return base;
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
  await checkLocal(absolute);
  const information = await lstat(absolute);
  const relative = path.relative(root, absolute);
  if (skipPath(relative)) return;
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

  constructor(readonly workspaceRoot: string) {
    // Match fs.promises.realpath, including expansion of Windows 8.3 temporary paths.
    this.workspaceRoot = realpathSync.native(workspaceRoot);
    this.directory = path.join(this.workspaceRoot, '.axcor', 'collaboration');
    this.tasksDirectory = path.join(this.directory, 'tasks');
  }

  private taskDirectory(taskId: string): string {
    return path.join(this.tasksDirectory, safeTaskId(taskId));
  }

  private taskFile(taskId: string): string {
    return path.join(this.taskDirectory(taskId), 'task.json');
  }

  async create(input: CollaborationTaskInput): Promise<CollaborationTask> {
    await ensureDirectory(this.workspaceRoot, '.axcor', 'collaboration', 'tasks');
    await writeFile(path.join(this.directory, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const now = new Date().toISOString();
    const task: CollaborationTask = {
      ...input,
      id: 'collab_' + randomUUID(),
      protocolVersion: input.collaborator.fingerprint ? COLLABORATION_PROTOCOL_VERSION : 1,
      status: 'awaiting_approval',
      conclusions: [],
      evidence: [],
      createdAt: now,
      updatedAt: now,
    };
    await mkdir(this.taskDirectory(task.id), { mode: 0o700 });
    await writeJsonAtomic(this.taskFile(task.id), task);
    await this.appendEvent(task.id, 'task.created', input.requester.agentId, { type: input.type });
    return task;
  }

  async get(taskId: string): Promise<CollaborationTask | undefined> {
    try {
      const file = this.taskFile(taskId);
      await checkLocal(file);
      const task = JSON.parse(await readFile(file, 'utf8')) as CollaborationTask;
      if (task.id !== taskId) throw Error('Collaboration task identity mismatch.');
      return task;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async list(): Promise<CollaborationTask[]> {
    try {
      await checkLocal(this.tasksDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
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
    const log = path.join(this.taskDirectory(taskId), 'events.jsonl');
    await checkLocal(this.taskDirectory(taskId));
    const info = await lstat(log).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Invalid collaboration event log.');
    const event: CollaborationTaskEvent = {
      id: 'event_' + randomUUID(),
      taskId: safeTaskId(taskId),
      type,
      at: new Date().toISOString(),
      actor,
      detail,
    };
    await writeFile(log, JSON.stringify(event) + '\n', {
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
    for (const requested of policy.paths) {
      if (task.source.workflowId && !(await lstat(withinRoot(this.workspaceRoot, requested))).isFile())
        throw Error('Select a regular workflow file.');
      await collectFiles(this.workspaceRoot, requested, paths);
    }
    const unique = [...new Set(paths)].sort();
    if (task.source.workflowId && (!unique.length || SENSITIVE_NAME.test(path.basename(task.source.workflowId))))
      throw Error('This workflow is excluded from snapshots.');
    if (unique.length > policy.maxFiles) throw new Error('Snapshot exceeds the file limit.');
    const snapshotId = 'snapshot_' + randomUUID();
    const directory = await ensureDirectory(this.taskDirectory(taskId), 'evidence', 'snapshots', snapshotId);
    const files: EvidenceSnapshot['files'] = [];
    let totalBytes = 0;
    for (const relative of unique) {
      if (SENSITIVE_NAME.test(path.basename(relative))) continue;
      const original = await localText(this.workspaceRoot, relative).catch(() => {
        throw Error('Select a UTF-8 file without links, no larger than 256 KiB.');
      });
      if (original.includes('\0') || /-----BEGIN .*PRIVATE KEY-----/i.test(original))
        throw Error('Binary files and private keys are not permitted.');
      const redacted = original.replace(/[^\r\n]+/g, line =>
        display(line) !== line || /cookie|pwd\s*[:=]/i.test(line) ? '[REDACTED]' : line,
      );
      const content = Buffer.from(redacted);
      if (totalBytes + content.byteLength > policy.maxBytes) throw new Error('Snapshot exceeds the byte limit.');
      const target = path.join(directory, relative);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, content, { mode: 0o600, flag: 'wx' });
      totalBytes += content.byteLength;
      files.push({
        path: relative.split(path.sep).join('/'),
        bytes: content.byteLength,
        contentHash: hash(content),
        redacted: redacted !== original,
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

  async readSnapshot(task: CollaborationTask): Promise<EvidenceSnapshot> {
    return (await this.readControlledWorkflow(task)).snapshot;
  }

  async readControlledWorkflow(task: CollaborationTask) {
    const id = safeTaskId(task.snapshotId!);
    const directory = path.join(this.taskDirectory(task.id), 'evidence', 'snapshots', id);
    const read = (name: string) =>
      localText(this.workspaceRoot, path.relative(this.workspaceRoot, path.join(directory, name)));
    const manifest: EvidenceSnapshot = JSON.parse(await read('manifest.json'));
    const file = manifest?.files?.[0];
    if (!file || !task.source.workflowId || file.path !== task.source.workflowId)
      throw Error('Snapshot does not match this workflow. Create a new task.');
    const saved = await read(file.path);
    const bytes = Buffer.byteLength(saved);
    const fields = {
      id,
      taskId: task.id,
      paths: task.source.paths,
      files: [{ path: file.path, bytes, contentHash: hash(saved), redacted: file.redacted === true }],
      totalBytes: bytes,
      capturedAt: manifest.capturedAt,
      expiresAt: manifest.expiresAt,
    };
    const manifestHash = hash(JSON.stringify(fields));
    if (
      !isDeepStrictEqual(manifest, { ...fields, manifestHash }) ||
      !Number.isFinite(Date.parse(manifest.capturedAt)) ||
      !(Date.parse(manifest.expiresAt) > Date.now()) ||
      !task.evidence.some(ref => ref.snapshotId === id && ref.contentHash === manifestHash)
    )
      throw Error('Snapshot invalid or expired. Create a new task.');
    return { snapshot: manifest, text: saved };
  }
}
