import { customRunName, readArtifactRules } from '../shared/artifactRules';
import { listProjectGitRemotes } from '../workflowCheckout';
import { previewSharedExperiment, confirmSharedExperiment } from '../sharedExperiments';
import type { ExperimentShareConfirmation } from '../shared/sharedExperiment';
import type { ScoreSnapshot } from '../shared/workflowScore';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'yaml';
import type { CreateRunInput, Run, WorkflowVersion } from '../shared/protocol';
import type { EvidenceRunOutcome, LocalExperiment, RunEvidence } from '../shared/runEvidence';
import { ExecutionBackendApiError, mapRun, mapSession } from './api';
import {
  executionWorkspaceSignal,
  getWorkflowRunDetails,
  getSessionRunDetails,
  isSessionRun,
  startSessionRun,
  startWorkflowRun,
  stopStandaloneSession,
} from './http';

type Request = <T>(operation: string, fields?: Record<string, unknown>) => Promise<T>;
interface Pending {
  runId: string;
  runCreatedAt: string;
  directory: string;
  outcome?: EvidenceRunOutcome;
}
interface Checkout {
  token: string;
  directory: string;
  source: string;
  inputBaseCommit?: string;
  program?: string;
}

export class RemoteEvidence {
  private readonly signal = executionWorkspaceSignal();
  private monitoring = false;
  private refreshPending = false;
  constructor(
    private readonly root: string,
    private readonly request: Request,
  ) {}

  readonly git = {
    execute: async (args: string[], input?: string) => {
      this.signal.throwIfAborted();
      const { code, output, failure } = await this.request<{ code: number; output: string; failure?: string }>(
        'share-git',
        { args, input },
      );
      this.signal.throwIfAborted();
      if (code) {
        const reasons = new Map([
          ['authentication', 'authentication failed. Check the Git credentials in this workspace.'],
          ['permission', 'permission denied. Check repository access and branch permissions.'],
          ['network', 'network unavailable. Check connectivity from this workspace.'],
          ['repository', 'repository unavailable. Check the configured remote.'],
          ['conflict', 'conflicting updates. Refresh before retrying.'],
          ['timeout', 'timed out after 60 seconds. Check connectivity and retry.'],
        ]);
        const operation = args.find(arg => /^[a-z-]+$/.test(arg) && !arg.startsWith('-')) ?? 'operation';
        const message =
          'Remote Git ' +
          operation +
          ' failed: ' +
          (reasons.get(failure ?? '') ?? 'check the remote Git configuration.');
        throw Object.assign(new Error(message), { code, stderr: message });
      }
      return output;
    },
  };

  remotes() {
    return listProjectGitRemotes(this.git);
  }

  async share(
    runId: string,
    runCreatedAt: string,
    remote: string,
    experimentId?: string,
    confirmation?: ExperimentShareConfirmation,
  ) {
    const message = 'Record experiment run ' + runId;
    const evidence = await this.request<RunEvidence>('commit', {
      runId,
      runCreatedAt,
      experimentId,
      message,
      preview: true,
    });
    if (!evidence.experimentId) throw new Error('Missing experiment identity.');
    const preview = await previewSharedExperiment(
      this.git,
      remote,
      evidence,
      evidence.experimentId,
      evidence.workflowPath,
      confirmation,
    );
    return confirmSharedExperiment(
      this.git,
      remote,
      preview,
      confirmation,
      () => !this.signal.aborted,
      () => this.commit(runId, runCreatedAt, message, evidence.experimentId),
    );
  }

  saveScore(score: ScoreSnapshot, replace: boolean, experimentId?: string) {
    return this.request('score', {
      runId: score.runId,
      runCreatedAt: score.runCreatedAt,
      score,
      replace,
      experimentId,
    });
  }
  list(summariesOnly = false) {
    return this.request<LocalExperiment[]>('list', { summariesOnly });
  }
  read(runId: string, runCreatedAt: string) {
    return this.request<RunEvidence | undefined>('read', { runId, runCreatedAt });
  }
  commit(runId: string, runCreatedAt: string, message: string, experimentId?: string) {
    return this.request<RunEvidence>('commit', { runId, runCreatedAt, message, experimentId });
  }
  async retry(runId: string, runCreatedAt: string) {
    let report = await this.request<RunEvidence>('retry', { runId, runCreatedAt });
    while (report.state === 'collecting') {
      await delay(500, undefined, { signal: this.signal });
      report = await this.request<RunEvidence>('read', { runId, runCreatedAt });
    }
    return report;
  }
  async save(runId: string, runCreatedAt: string) {
    const existing = await this.read(runId, runCreatedAt);
    if (existing) return existing;
    this.signal.throwIfAborted();
    let run: Run;
    let directory: string | null | undefined;
    let program: string | undefined;
    let runName: string | undefined;
    if (isSessionRun(runId)) {
      const session = await getSessionRunDetails(runId);
      run = mapSession(session);
      directory = session.project_dir;
      runName = customRunName(session.name);
    } else {
      const detail = await getWorkflowRunDetails(runId);
      run = mapRun(detail.run);
      directory = detail.run.work_dir;
      program = detail.run.program_ref;
      runName = customRunName(detail.run.label, program);
    }
    if (directory !== this.root || run.id !== runId || run.createdAt !== runCreatedAt) {
      throw new Error('Controller run does not belong to this workspace.');
    }
    return this.request<RunEvidence>('save', {
      runId,
      runCreatedAt,
      status: run.status,
      runName,
      workflowPath: run.workflowVersion?.path ?? program,
      sourceCommit: run.workflowVersion?.commit,
    });
  }
  async start(
    input: CreateRunInput,
    remember: (dir: string, program: string, version: WorkflowVersion) => Promise<void>,
  ) {
    const workflow = input.runtime === 'workflow';
    if (workflow && !input.programPath) throw new Error('A workflow file is required.');
    const checkout = await this.request<Checkout>('prepare', {
      input: input.evidence?.input,
      path: workflow ? input.programPath : undefined,
      runName: customRunName(input.label, input.programPath),
    });
    const { token, directory, source } = checkout;
    const isolated: CreateRunInput = { ...input, workspacePath: directory, programPath: undefined };
    const version: WorkflowVersion = {
      kind: 'commit',
      commit: source,
      baseCommit: checkout.inputBaseCommit,
      path: input.programPath,
      sourceDirectory: this.root,
      executionDirectory: directory,
    };
    let submitting = false;
    let accepted = false;
    try {
      this.signal.throwIfAborted();
      if (workflow && input.programPath) {
        const config = parse(checkout.program ?? '', { schema: 'core', merge: true });
        if (![undefined, null, '', '.'].includes(config?.work_dir))
          throw new Error('Isolated workflow work_dir must be empty or ".".');
        const artifacts = readArtifactRules(checkout.program ?? '');
        if (artifacts) await this.request('configure', { token, artifacts });
        isolated.programPath = path.posix.join(directory, input.programPath);
        await remember(directory, isolated.programPath, version);
      }
      this.signal.throwIfAborted();
      submitting = true;
      const confirm = () => {
        accepted = true;
      };
      const run = workflow
        ? await startWorkflowRun(isolated, confirm, async () => version)
        : await startSessionRun(isolated, confirm);
      await this.request('register', { token, runId: run.id, runCreatedAt: run.createdAt });
      if (workflow) this.resume();
      return run;
    } catch (error) {
      if (
        !submitting ||
        (!accepted && error instanceof ExecutionBackendApiError && error.status >= 400 && error.status < 500)
      ) {
        await this.request('discard', { token });
        throw error;
      }
      throw new Error('AXCOR_RUN_UNCERTAIN: Check the remote run list before submitting again.');
    }
  }
  async endSession(runId: string) {
    const session = await getSessionRunDetails(runId);
    const run = mapSession(session);
    const identity = { runId, runCreatedAt: run.createdAt };
    const report = await this.read(runId, run.createdAt);
    if (report?.sessionEnded) return true;
    if (run.id !== runId || report?.state !== 'awaiting-end') return false;
    await this.request('verify-session', { ...identity, directory: session.project_dir });
    this.signal.throwIfAborted();
    await stopStandaloneSession(runId);
    const outcome = ['completed', 'failed'].includes(run.status) ? run.status : 'cancelled';
    await this.request('finish', { ...identity, directory: session.project_dir, outcome });
    return true;
  }
  async recover(directories: Map<Run, string>) {
    const runs = [];
    for (const [run, directory] of directories) {
      if (directory.includes('/axcor-studio/experiments/')) {
        runs.push({ runId: run.id, runCreatedAt: run.createdAt, directory, runtime: run.runtimeId });
      }
    }
    if (runs.length) await this.request('recover', { runs });
    this.resume();
  }

  private resume() {
    if (this.signal.aborted) return;
    if (this.monitoring) {
      this.refreshPending = true;
      return;
    }
    this.monitoring = true;
    void this.watch()
      .catch(error => {
        if (!this.signal.aborted) console.error('[remote experiments]', error);
      })
      .finally(() => {
        this.monitoring = false;
        if (this.refreshPending) this.resume();
      });
  }
  private async watch() {
    for (;;) {
      this.refreshPending = false;
      const pending = await this.request<Pending[]>('pending');
      if (!pending.length) return;
      for (const item of pending) {
        this.signal.throwIfAborted();
        if (item.outcome) {
          await this.request('finish', { ...item });
          continue;
        }
        const detail = await getWorkflowRunDetails(item.runId).catch(() => undefined);
        if (!detail || detail.sessions.some(session => session.in_flight)) continue;
        const run = mapRun(detail.run);
        if (
          run.id === item.runId &&
          run.createdAt === item.runCreatedAt &&
          ['completed', 'failed', 'cancelled'].includes(run.status)
        ) {
          await this.request('finish', { ...item, directory: detail.run.work_dir, outcome: run.status });
        }
      }
      await delay(1000, undefined, { signal: this.signal });
    }
  }
}
