import { projectIdentity } from '../experimentProject';
import { spawn } from 'node:child_process';
import type { ScoreSnapshot } from '../shared/workflowScore';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'yaml';
import type { CreateRunInput, Run, WorkflowVersion } from '../shared/protocol';
import {
  assertCleanWorkspace,
  createExperimentCommit,
  git,
  prepareGitCheckout,
  removeGitWorktree,
  releaseExperimentTree,
  retainExperimentTree,
  RUN_EVIDENCE_WORKTREES,
  type GitWorktree,
} from '../workflowCheckout';
import {
  EVIDENCE_DIRTY_WORKSPACE,
  type EvidenceTest,
  type LocalExperiment,
  type RunEvidence,
} from '../shared/runEvidence';
import {
  ExecutionBackendApiError,
  mapRun,
  mapSession,
  type BackendRunDetailResponse,
  type BackendSessionRecord,
} from './api';
import {
  experimentLogLimit,
  isExperimentLog,
  previewSharedExperiment,
  confirmSharedExperiment,
} from '../sharedExperiments';
import type { ExperimentLog, ExperimentShareConfirmation, SharedExperimentReport } from '../shared/sharedExperiment';
import { compareSnapshots, snapshotWorkspace, type FileState, type Snapshot } from './evidenceSnapshot';

const testTimeLimit = 5 * 60 * 1000;
const outputLimit = 64 * 1024;

function terminateTest(pid: number): void {
  if (process.platform === 'win32') {
    const taskkill = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    taskkill.on('error', () => {});
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') console.error('[evidence] test termination failed', error);
  }
}

function runTest(command: string, cwd: string, signal: AbortSignal, timeoutMs: number): Promise<EvidenceTest> {
  if (signal.aborted) return Promise.resolve({ status: 'not-run', reason: 'start-failed' });
  return new Promise(resolve => {
    const child = spawn(command, { cwd, shell: true, detached: process.platform !== 'win32', windowsHide: true });
    let output = Buffer.alloc(0);
    let truncated = false;
    let timedOut = false;
    const collect = (chunk: Buffer): void => {
      const remaining = outputLimit - output.length;
      truncated ||= chunk.length > remaining;
      if (remaining > 0) output = Buffer.concat([output, chunk.subarray(0, remaining)]);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.stdin.end();
    const stop = (): void => {
      if (child.pid) terminateTest(child.pid);
      child.stdout.destroy();
      child.stderr.destroy();
    };
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    child.once('error', error =>
      resolve({ status: 'not-run', reason: 'start-failed', detail: (error as NodeJS.ErrnoException).code }),
    );
    child.once('close', (exitCode, exitSignal) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      const interrupted = timedOut || signal.aborted || exitSignal !== null;
      resolve({
        status: interrupted ? 'interrupted' : exitCode === 0 ? 'passed' : 'failed',
        command,
        output: output.toString('utf8'),
        truncated,
        exitCode,
        signal: exitSignal,
        timedOut,
      });
    });
  });
}

type ReadRun = (id: string) => Promise<BackendRunDetailResponse | undefined>;
type ReadSession = (id: string) => Promise<BackendSessionRecord | undefined>;
type Submit = (input: CreateRunInput, accepted: (runId: string) => void, version: WorkflowVersion) => Promise<Run>;

interface Capture {
  root: string;
  directory: string;
  baselineAt: string;
  before: Snapshot;
  command: string;
  worktree?: GitWorktree;
  baseCommit?: string;
  workflowPath?: string;
}

function experimentKey(root: string, runId: string, createdAt: string, project?: string) {
  return createHash('sha256')
    .update(JSON.stringify(project ? [root, runId, createdAt, project] : [root, runId, createdAt]))
    .digest('hex');
}

// A path-only legacy report must have a retained local ref in this clone.
async function legacyRef(root: string, id: string, record: RunEvidence) {
  const branch = record.experiment?.state === 'committed' ? record.experiment.branch : 'experiments/' + id;
  if (!/^experiments\/[a-f0-9]{12,64}$/.test(branch)) return false;
  const tip = await git(root, ['rev-parse', '--verify', 'refs/heads/' + branch]).catch(() => undefined);
  if (record.experiment?.state === 'committed') return tip === record.experiment.commit;
  return Boolean(
    tip ||
    (await git(root, ['rev-parse', '--verify', 'refs/axcor/experiments/' + id + '^{tree}']).catch(() => undefined)),
  );
}

export class RunEvidenceCollector {
  private readonly stop = new AbortController();
  private readonly failedCaptures = new Map<string, Capture>();
  private readonly active = new Map<string, RunEvidence>();
  private readonly endingSessions = new Set<string>();
  private readonly manualSaves = new Map<string, Promise<RunEvidence>>();
  private readonly savingExperiments = new Set<string>();

  constructor(
    private readonly reports: string,
    private readonly readRun: ReadRun,
    private readonly pollMs = 1000,
    private readonly testTimeoutMs = testTimeLimit,
  ) {}

  async start(input: CreateRunInput, submit: Submit, readSession?: ReadSession): Promise<Run> {
    if (!input.workspacePath || !input.evidence) throw new Error('Run evidence requires a local workspace.');
    const root = await fs.realpath(input.workspacePath);
    if (input.runtime === 'workflow' && !input.programPath) throw new Error('A workflow file is required.');
    await assertCleanWorkspace(root, `${EVIDENCE_DIRTY_WORKSPACE}: Commit or stash workspace changes first.`);
    const checkout = await prepareGitCheckout(
      input.workspacePath,
      input.runtime === 'workflow' ? input.programPath : undefined,
      'HEAD',
      RUN_EVIDENCE_WORKTREES,
    );
    const directory = checkout.workspacePath;
    let acceptedId: string | undefined;
    let submitted = false;
    try {
      const before = await snapshotWorkspace(directory);
      const program =
        input.runtime === 'workflow'
          ? await this.exclusiveProgram(checkout.programPath, directory, before)
          : undefined;
      const capture = {
        root,
        directory,
        before,
        baselineAt: new Date().toISOString(),
        command: input.evidence.testCommand.trim(),
        worktree: checkout.worktree,
        baseCommit: checkout.version.commit,
        workflowPath: checkout.version.path,
      };
      this.stop.signal.throwIfAborted();
      submitted = true;
      try {
        const run = await submit(
          { ...input, workspacePath: directory, programPath: program },
          id => {
            acceptedId = id;
          },
          checkout.version,
        );
        if (input.runtime === 'session') await this.registerSession(capture, run);
        else this.watch(capture, run.id, run);
        return run;
      } catch (error) {
        if (acceptedId && input.runtime === 'workflow') this.watch(capture, acceptedId);
        if (acceptedId && input.runtime === 'session' && readSession) {
          void this.recoverSession(capture, acceptedId, readSession).catch(error => {
            if (!this.stop.signal.aborted) console.error('[evidence] could not recover session', error);
          });
        }
        throw error;
      }
    } catch (error) {
      if (
        !submitted ||
        (!acceptedId && error instanceof ExecutionBackendApiError && error.status >= 400 && error.status < 500)
      ) {
        await removeGitWorktree(checkout.worktree).catch(error => console.error('[evidence] cleanup failed', error));
      }
      throw error;
    }
  }

  private async exclusiveProgram(file: string | undefined, directory: string, before: Snapshot): Promise<string> {
    const relative = path.relative(directory, file ?? directory);
    if (!before.has(relative.split(path.sep).join('/'))) {
      throw new Error('The workflow file must be inside the exclusive workspace.');
    }
    const program = path.join(directory, relative);
    if ((await fs.stat(program)).size > 2 * 1024 * 1024) {
      throw new Error('The workflow file exceeds the 2 MiB evidence validation limit.');
    }
    const config = parse(await fs.readFile(program, 'utf8'), { schema: 'core', merge: true }) as {
      work_dir?: unknown;
    } | null;
    if (config?.work_dir != null && config.work_dir !== '' && config.work_dir !== '.') {
      throw new Error('Exclusive evidence requires the workflow work_dir to be empty or ".".');
    }
    return program;
  }

  private async recoverSession(capture: Capture, id: string, readSession: ReadSession): Promise<void> {
    const { signal } = this.stop;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const session = await readSession(id).catch(() => undefined);
      signal.throwIfAborted();
      if (session?.id === id && session.project_dir && path.resolve(session.project_dir) === capture.directory) {
        await this.registerSession(capture, mapSession(session));
        return;
      }
      await delay(this.pollMs, undefined, { signal });
    }
    throw new Error('The controller did not confirm the submitted session.');
  }

  private async registerSession(capture: Capture, run: Run): Promise<void> {
    const key = await this.key(capture.root, run.id, run.createdAt);
    await fs.mkdir(this.reports, { recursive: true, mode: 0o700 });
    await fs.writeFile(this.sessionBaseline(key), JSON.stringify({ ...capture, before: [...capture.before] }), {
      mode: 0o600,
    });
    await this.save(key, {
      runId: run.id,
      runCreatedAt: run.createdAt,
      workspaceRoot: capture.root,
      baselineAt: capture.baselineAt,
      state: 'awaiting-end',
    });
  }

  private sessionBaseline(key: string): string {
    return path.join(this.reports, key + '.baseline.json');
  }

  async endSession(root: string, session: BackendSessionRecord, stop: () => Promise<void>): Promise<boolean> {
    const run = mapSession(session);
    const pending = await this.read(root, run.id, run.createdAt);
    if (!pending) return false;
    if (pending.sessionEnded) return true;
    if (pending.state !== 'awaiting-end') return false;

    const key = await this.key(pending.workspaceRoot, run.id, run.createdAt);
    if (this.endingSessions.has(key)) return true;
    this.endingSessions.add(key);
    try {
      const saved = JSON.parse(await fs.readFile(this.sessionBaseline(key), 'utf8')) as Omit<Capture, 'before'> & {
        before: Array<[string, FileState]>;
      };
      if (!session.project_dir || path.resolve(session.project_dir) !== saved.directory) {
        throw new Error('The controller did not confirm the exclusive workspace for this session.');
      }
      await stop();
      const collecting: RunEvidence = { ...pending, state: 'collecting', sessionEnded: true };
      this.active.set(key, collecting);
      await this.save(key, collecting).catch(error =>
        console.error('[evidence] could not save ended session', error),
      );
      const outcome = run.status === 'completed' || run.status === 'failed' ? run.status : 'cancelled';
      void this.finish(key, collecting, { ...saved, before: new Map(saved.before) }, outcome)
        .catch(error => console.error('[evidence] session capture failed', error))
        .finally(() => this.endingSessions.delete(key));
    } catch (error) {
      this.endingSessions.delete(key);
      throw error;
    }
    return true;
  }

  private async key(root: string, runId: string, createdAt: string) {
    const project = await projectIdentity(root);
    const legacy = experimentKey(root, runId, createdAt);
    if (!project) return legacy;
    const scoped = experimentKey(root, runId, createdAt, project);
    const file = path.join(this.reports, legacy + '.json');
    if (await fs.stat(file).catch(() => undefined)) {
      const record: RunEvidence = JSON.parse(await fs.readFile(file, 'utf8'));
      if (record.projectIdentity === project || (await legacyRef(root, legacy, record))) return legacy;
    }
    return scoped;
  }

  // Separate writes keep a concurrent acceptance capture or Git commit from rolling a score back.
  async saveScore(root: string, score: ScoreSnapshot, replace: boolean, experimentId?: string) {
    const selected =
      experimentId === undefined
        ? undefined
        : await this.selectedExperiment(root, score.runId, score.runCreatedAt, experimentId);
    if (experimentId !== undefined && !selected) throw new Error('Experiment not found.');
    const directory = selected?.workspaceRoot ?? (await this.savedRoot(root, score.runId, score.runCreatedAt));
    const key = selected?.experimentId ?? (await this.key(directory, score.runId, score.runCreatedAt));
    const report = selected ?? (await this.read(directory, score.runId, score.runCreatedAt));
    if (replace && !report) throw new Error('Experiment not found.');
    if (!replace && report?.scoreSnapshot) return;
    await fs.mkdir(this.reports, { recursive: true, mode: 0o700 });
    const file = path.join(this.reports, key + '.score');
    const staging = file + '.' + randomUUID();
    await fs.writeFile(staging, JSON.stringify(score), { mode: 0o600 });
    try {
      if (replace || !report) await fs.rename(staging, file);
      else
        await fs.link(staging, file).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
    } finally {
      await fs.rm(staging, { force: true });
    }
  }

  private async withScore<T extends RunEvidence>(key: string, record: T): Promise<T> {
    try {
      const score = JSON.parse(await fs.readFile(path.join(this.reports, key + '.score'), 'utf8'));
      if (score.runId === record.runId && score.runCreatedAt === record.runCreatedAt)
        return { ...record, scoreSnapshot: score };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return record;
  }

  async read(root: string, runId: string, createdAt: string) {
    const key = await this.key(await fs.realpath(root), runId, createdAt);
    const report = await this.readReport(key, root);
    return report && this.withScore(key, report);
  }

  private async readReport(key: string, root: string): Promise<RunEvidence | undefined> {
    if (this.active.has(key)) return this.active.get(key);
    try {
      const evidence = JSON.parse(await fs.readFile(path.join(this.reports, key + '.json'), 'utf8')) as RunEvidence;
      if (
        evidence.projectIdentity &&
        evidence.projectIdentity !== (await projectIdentity(root)) &&
        !(await legacyRef(root, key, evidence))
      )
        return;
      if (evidence.retryable) return (await this.recovery(key))?.evidence ?? evidence;
      if (evidence.state !== 'collecting') return evidence;
      return (await this.recovery(key))?.evidence ?? { ...evidence, state: 'incomplete' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return (await this.recovery(key))?.evidence;
      throw error;
    }
  }

  async saveManual(
    root: string,
    runId: string,
    runCreatedAt: string,
    readSession?: ReadSession,
  ): Promise<RunEvidence> {
    const workspaceRoot = await this.savedRoot(root, runId, runCreatedAt);
    const experimentId = await this.key(workspaceRoot, runId, runCreatedAt);
    const inFlight = this.manualSaves.get(experimentId);
    if (inFlight) return inFlight;
    const save = this.persistManual(workspaceRoot, runId, runCreatedAt, experimentId, readSession);
    this.manualSaves.set(experimentId, save);
    try {
      return await save;
    } finally {
      this.manualSaves.delete(experimentId);
    }
  }

  private async persistManual(
    workspaceRoot: string,
    runId: string,
    runCreatedAt: string,
    experimentId: string,
    readSession?: ReadSession,
  ): Promise<RunEvidence> {
    const existing = await this.read(workspaceRoot, runId, runCreatedAt);
    if (existing) return existing;
    const session = readSession ? await readSession(runId) : undefined;
    const graph = readSession ? undefined : (await this.readRun(runId))?.run;
    const directory = session?.project_dir ?? graph?.work_dir;
    const run = session ? mapSession(session) : graph && mapRun(graph);
    if (
      !directory ||
      !run ||
      run.id !== runId ||
      !runCreatedAt ||
      run.createdAt !== runCreatedAt ||
      (await fs.realpath(directory)) !== workspaceRoot
    ) {
      throw new Error('Controller run does not belong to this workspace.');
    }
    const { status, workflowVersion } = run;
    const outcome = status === 'completed' || status === 'failed' || status === 'cancelled' ? status : undefined;
    if (graph && !outcome) throw new Error('Wait for the workflow to finish before saving.');
    const evidence: LocalExperiment = {
      experimentId,
      workspaceRoot,
      runId,
      runCreatedAt,
      outcome,
      state: 'ready',
      manual: true,
      baselineAt: runCreatedAt,
      capturedAt: new Date().toISOString(),
      workflowPath: workflowVersion?.path ?? graph?.program_ref,
      sourceCommit: workflowVersion?.commit,
    };
    await this.save(experimentId, evidence);
    return this.withScore(experimentId, evidence);
  }

  private async projectRoots(canonical: string) {
    const roots = new Set([canonical]);
    const listing = await git(canonical, ['worktree', 'list', '--porcelain', '-z']).catch(() => '');
    const paths = listing.split('\0\0').map(entry => entry.split('\0')[0].slice('worktree '.length));
    if (paths.includes(canonical)) for (const directory of paths) if (directory) roots.add(directory);
    return roots;
  }

  private async savedRoot(root: string, runId: string, createdAt: string) {
    const canonical = await fs.realpath(root);
    if (await this.read(canonical, runId, createdAt)) return canonical;
    for (const directory of await this.projectRoots(canonical)) {
      if (directory === canonical) continue;
      const file = path.join(this.reports, (await this.key(directory, runId, createdAt)) + '.json');
      if (await fs.stat(file).catch(() => undefined)) return directory;
    }
    return canonical;
  }

  async listExperiments(root: string): Promise<LocalExperiment[]> {
    const canonical = await fs.realpath(root);
    const files = await fs.readdir(this.reports).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const roots = await this.projectRoots(canonical);
    const project = await projectIdentity(canonical);
    const records: LocalExperiment[] = [];
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const raw = await fs.readFile(path.join(this.reports, file), 'utf8');
      let record: RunEvidence;
      try {
        record = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!record?.workspaceRoot || !['ready', 'incomplete'].includes(record.state)) continue;
      const legacy = experimentKey(record.workspaceRoot, record.runId, record.runCreatedAt);
      const experimentId = file.slice(0, -5);
      if (experimentId === legacy) {
        if (!roots.has(record.workspaceRoot) || (!project && record.projectIdentity)) continue;
        if (project && record.projectIdentity !== project && !(await legacyRef(canonical, legacy, record))) continue;
      } else if (
        !project ||
        record.projectIdentity !== project ||
        experimentId !== experimentKey(record.workspaceRoot, record.runId, record.runCreatedAt, project)
      )
        continue;

      const { experiment } = record;
      const entry: LocalExperiment = { ...record, experimentId, projectIdentity: project };
      if (experiment?.state === 'ready') {
        entry.sourceCommit ??= experiment.baseCommit;
        entry.snapshotTree ??= await git(canonical, [
          '--no-replace-objects',
          'rev-parse',
          '--verify',
          'refs/axcor/experiments/' + experimentId + '^{tree}',
        ]).catch(() => undefined);
        if (!entry.snapshotTree)
          entry.experiment = { state: 'unavailable', error: 'The original Git tree was not retained.' };
      }
      if (!entry.sourceCommit && experiment?.state === 'committed' && /^[a-f0-9]{40,64}$/.test(experiment.commit)) {
        entry.sourceCommit = await git(canonical, [
          '--no-replace-objects',
          'rev-parse',
          '--verify',
          experiment.commit + '^',
        ]).catch(() => undefined);
      }
      records.push(await this.withScore(experimentId, entry));
    }
    return records;
  }

  private async selectedExperiment(root: string, runId: string, createdAt: string, id: string) {
    return (await this.listExperiments(root)).find(
      item => item.experimentId === id && item.runId === runId && item.runCreatedAt === createdAt,
    );
  }

  async commitExperiment(
    root: string,
    runId: string,
    createdAt: string,
    message: string,
    preview = false,
    experimentId?: string,
  ): Promise<RunEvidence> {
    const selected =
      experimentId === undefined ? undefined : await this.selectedExperiment(root, runId, createdAt, experimentId);
    if (experimentId !== undefined && !selected) throw new Error('The selected experiment is unavailable.');
    const savedRoot = selected?.workspaceRoot ?? (await this.savedRoot(root, runId, createdAt));
    const key = selected?.experimentId ?? (await this.key(savedRoot, runId, createdAt));
    if (this.savingExperiments.has(key)) throw new Error('The experiment commit is already in progress.');
    this.savingExperiments.add(key);
    try {
      const evidence = selected ?? (await this.read(savedRoot, runId, createdAt));
      if (evidence?.experiment?.state === 'committed') return evidence;
      if (!evidence || evidence.experiment?.state !== 'ready') {
        throw new Error('This run does not have a saved Git tree to commit.');
      }
      const { baseCommit } = evidence.experiment;
      const repository = root;
      const committed = await createExperimentCommit(repository, key, baseCommit, runId, createdAt, message, preview);
      const updated: RunEvidence = { ...evidence, experiment: { state: 'committed', ...committed } };
      if (preview) return updated;
      await this.save(key, updated);
      this.active.delete(key);
      await releaseExperimentTree(repository, key).catch(error => console.error('[evidence] cleanup failed', error));
      return updated;
    } finally {
      this.savingExperiments.delete(key);
    }
  }

  async authoredExperiment(root: string, report: SharedExperimentReport): Promise<RunEvidence | undefined> {
    const evidence = await this.selectedExperiment(root, report.runId, report.runCreatedAt, report.id);
    if (evidence?.experiment?.state === 'committed' && evidence.experiment.commit === report.snapshotCommit) {
      return evidence;
    }
  }

  async shareExperiment(
    root: string,
    runId: string,
    createdAt: string,
    remote: string,
    recoverVersion: () => Promise<Run>,
    currentWorkspace: () => boolean,
    confirmation?: ExperimentShareConfirmation,
    experimentId?: string,
  ) {
    const canonical = await fs.realpath(root);
    const message = 'Record experiment run ' + runId;
    const evidence = await this.commitExperiment(canonical, runId, createdAt, message, true, experimentId);
    if (evidence.experiment?.state !== 'committed') throw new Error('Missing experiment snapshot.');
    const id = evidence.experimentId ?? (await this.key(evidence.workspaceRoot, runId, createdAt));
    let workflowPath = evidence.workflowPath;
    if (!workflowPath && !evidence.sessionEnded) {
      const run = await recoverVersion().catch(() => undefined);
      const parent = await git(canonical, ['--no-replace-objects', 'rev-parse', evidence.experiment.commit + '^']);
      if (run?.id === runId && run.createdAt === createdAt && run.workflowVersion?.commit === parent) {
        workflowPath = run.workflowVersion.path;
      }
    }
    const preview = await previewSharedExperiment(canonical, remote, evidence, id, workflowPath, confirmation);
    return confirmSharedExperiment(canonical, remote, preview, confirmation, currentWorkspace, () =>
      this.commitExperiment(canonical, runId, createdAt, message, false, id),
    );
  }

  close(): void {
    this.stop.abort();
  }

  private async save(key: string, evidence: RunEvidence): Promise<void> {
    await fs.mkdir(this.reports, { recursive: true, mode: 0o700 });
    const report = path.join(this.reports, key + '.json');
    if (!evidence.projectIdentity) {
      evidence.projectIdentity = await projectIdentity(evidence.workspaceRoot);
    }
    await fs.writeFile(report + '.tmp', JSON.stringify(evidence), { mode: 0o600 });
    await fs.rename(report + '.tmp', report);
  }

  private watch(capture: Capture, id: string, initial?: Run): void {
    void this.capture(capture, id, initial).catch(error => {
      if (!this.stop.signal.aborted) console.error('[evidence] capture failed', error);
    });
  }

  private async capture(capture: Capture, id: string, initial?: Run): Promise<void> {
    const { signal } = this.stop;
    let key: string | undefined;
    let evidence: RunEvidence | undefined;
    const register = async (run: Run): Promise<void> => {
      key = await this.key(capture.root, run.id, run.createdAt);
      evidence = {
        runId: run.id,
        runCreatedAt: run.createdAt,
        workspaceRoot: capture.root,
        baselineAt: capture.baselineAt,
        state: 'collecting',
      };
      this.active.set(key, evidence);
      await this.save(key, evidence).catch(error => console.error('[evidence] could not save pending report', error));
    };
    if (initial) await register(initial);

    for (;;) {
      signal.throwIfAborted();
      const detail = await this.readRun(id).catch(() => undefined);
      signal.throwIfAborted();
      if (detail) {
        const run = mapRun(detail.run);
        if (run.id === id && (!evidence || run.createdAt === evidence.runCreatedAt)) {
          const workDir = detail.run.work_dir;
          const status = run.status;
          const terminal = status === 'completed' || status === 'failed' || status === 'cancelled';
          const matchesWorkspace = Boolean(workDir) && path.resolve(workDir ?? '') === capture.directory;
          if (!evidence && matchesWorkspace) await register(run);
          if (key && evidence && !matchesWorkspace && (workDir || terminal)) {
            await this.publish(key, {
              ...evidence,
              state: 'incomplete',
              error: 'The controller did not confirm the exclusive workspace for this run.',
              test: { status: 'not-run', reason: 'capture-failed' },
            });
            return;
          }
          if (key && evidence && terminal && !detail.sessions.some(session => session.in_flight)) {
            await this.finish(key, evidence, capture, status);
            return;
          }
        }
      }
      await delay(this.pollMs, undefined, { signal });
    }
  }

  private async recovery(key: string) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(this.reports, key + '.retry.json'), 'utf8')) as {
        evidence: RunEvidence;
        capture: Omit<Capture, 'before'> & { before: Array<[string, FileState]> };
      };
      return { evidence: data.evidence, capture: { ...data.capture, before: new Map(data.capture.before) } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }

  async retryExperiment(root: string, runId: string, createdAt: string): Promise<RunEvidence> {
    const key = await this.key(await fs.realpath(root), runId, createdAt);
    if (this.savingExperiments.has(key)) throw new Error('The experiment is already being saved.');
    this.savingExperiments.add(key);
    try {
      const evidence = await this.read(root, runId, createdAt);
      if (evidence?.state === 'ready') return evidence;
      const capture = this.failedCaptures.get(key) ?? (await this.recovery(key))?.capture;
      if (
        !capture ||
        !evidence?.retryable ||
        evidence.experimentId !== key ||
        !evidence.outcome ||
        capture.root !== evidence.workspaceRoot ||
        capture.baselineAt !== evidence.baselineAt
      ) {
        throw new Error('No recoverable experiment for this run.');
      }
      return await this.finish(key, evidence, capture, evidence.outcome);
    } finally {
      this.savingExperiments.delete(key);
    }
  }

  private async finish(
    key: string,
    pending: RunEvidence,
    capture: Capture,
    outcome: NonNullable<RunEvidence['outcome']>,
  ): Promise<RunEvidence> {
    const evidence: RunEvidence = {
      ...pending,
      experimentId: key,
      sourceCommit: capture.baseCommit,
      state: 'incomplete',
      retryable: true,
      outcome,
    };
    if (capture.workflowPath) evidence.workflowPath = capture.workflowPath;
    delete evidence.error;
    this.active.set(key, { ...evidence, state: 'collecting', retryable: false });
    const file = path.join(this.reports, key + '.retry.json');
    const checkpoint = async () => {
      const data = { evidence, capture: { ...capture, before: evidence.changes ? [] : [...capture.before] } };
      await fs.mkdir(this.reports, { recursive: true, mode: 0o700 });
      await fs.writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
      await fs.rename(file + '.tmp', file);
    };
    try {
      if (!evidence.changes) {
        const after = await snapshotWorkspace(capture.directory);
        evidence.capturedAt = new Date().toISOString();
        evidence.changes = compareSnapshots(capture.before, after);
      }
      if (!evidence.test || (evidence.test.status === 'not-run' && evidence.test.reason === 'capture-failed')) {
        if (!capture.command) evidence.test = { status: 'not-run', reason: 'unconfigured' };
        else if (outcome !== 'completed') evidence.test = { status: 'not-run', reason: 'run-not-completed' };
        else {
          // If the app exits during acceptance, never execute the command a second time.
          evidence.test = {
            status: 'interrupted',
            command: capture.command,
            output: '',
            truncated: false,
            timedOut: false,
            signal: null,
            exitCode: null,
          };
          await checkpoint().catch(error => {
            delete evidence.test;
            throw error;
          });
          evidence.test = await runTest(
            capture.command,
            capture.directory,
            this.stop.signal,
            this.testTimeoutMs,
          ).catch((error): EvidenceTest => ({
            status: 'not-run',
            reason: 'start-failed',
            detail: (error as NodeJS.ErrnoException).code,
          }));
        }
      }
      await checkpoint();
      if (capture.worktree && capture.baseCommit) {
        evidence.snapshotTree = await retainExperimentTree(capture.worktree, key, capture.baseCommit);
        evidence.standaloneLogs = await collectStandaloneLogs(capture.worktree.directory).catch(error => {
          console.error('[evidence] could not collect optional standalone logs', error);
          return [];
        });
        evidence.experiment = {
          state: 'ready',
          repository: capture.worktree.repository,
          baseCommit: capture.baseCommit,
        };
      }
      evidence.state = 'ready';
      delete evidence.retryable;
      await this.save(key, evidence);
      this.failedCaptures.delete(key);
    } catch (error) {
      evidence.state = 'incomplete';
      evidence.retryable = true;
      evidence.error = error instanceof Error ? error.message : String(error);
      evidence.experiment = { state: 'unavailable', error: evidence.error };
      if (!evidence.changes) evidence.test = { status: 'not-run', reason: 'capture-failed' };
      try {
        await checkpoint();
        this.failedCaptures.delete(key);
        await this.save(key, evidence);
        this.active.delete(key);
      } catch (saveError) {
        console.error('[evidence] recovery persistence failed', saveError);
        this.failedCaptures.set(key, capture);
        this.active.set(key, evidence);
      }
      return evidence;
    }

    try {
      if (capture.worktree) await removeGitWorktree(capture.worktree);
      else await fs.rm(capture.directory, { recursive: true, force: true });
      await fs.rm(file, { force: true });
      if (evidence.sessionEnded) await fs.rm(this.sessionBaseline(key), { force: true });
    } catch (error) {
      console.error('[evidence] cleanup failed', error);
    }
    this.active.delete(key);
    return evidence;
  }

  private async publish(key: string, evidence: RunEvidence): Promise<void> {
    try {
      await this.save(key, evidence);
      this.active.delete(key);
    } catch (error) {
      this.active.set(key, { ...evidence, state: 'incomplete', error: String(error) });
    }
  }
}

async function collectStandaloneLogs(root: string): Promise<ExperimentLog[]> {
  const ignored = await git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard']);
  const logs: ExperimentLog[] = [];
  let remaining = experimentLogLimit;
  for (const file of ignored.split('\0')) {
    if (!file || file.length > 4096 || /[\r\n]/.test(file) || !isExperimentLog(file)) continue;
    const candidate = path.join(root, file);
    if ((await fs.realpath(candidate).catch(() => '')) !== candidate) continue;
    const info = await fs.lstat(candidate).catch(() => undefined);
    if (!info?.isFile() || info.size > remaining) continue;
    const handle = await fs.open(candidate, 'r').catch(() => undefined);
    if (!handle) continue;
    try {
      const bytes = Buffer.alloc(remaining + 1);
      const { bytesRead } = await handle.read(bytes);
      if (bytesRead > remaining) continue;
      const content = bytes.subarray(0, bytesRead).toString('utf8');
      if (content.includes('\0') || Buffer.byteLength(content) > remaining) continue;
      logs.push({ path: file, content });
      remaining -= Buffer.byteLength(content);
      if (remaining === 0 || logs.length === 16) break;
    } finally {
      await handle.close();
    }
  }
  return logs;
}
