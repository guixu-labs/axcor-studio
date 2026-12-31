import {
  getSessionTraceback,
  listCheckpointFiles,
  readCheckpointFile,
  replaySession,
  setSessionTracebackEnabled,
} from './sessionTraceback';
import { rollbackNodes } from './rollback';
import { experimentDiff } from '../experimentDiff';
import { readWorkflowScore, snapshotWorkflowScore } from '../observability/workflowScore';
import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import path from 'node:path';
import type { RemoteEvidence } from './remoteEvidence';
import { RunEvidenceCollector } from './runEvidence';
import type { ExperimentShareConfirmation } from '../shared/sharedExperiment';
import { git, listProjectGitRemotes } from '../workflowCheckout';
import {
  assertLiveSharedExperiment,
  getFetchedSharedExperiment,
  sharingDestination,
  updateSharedExperimentInsight,
} from '../sharedExperiments';
import {
  getExperimentInsightStatus,
  openExperimentInsight,
  openExperimentScore,
  uploadExperimentInsight,
} from '../observability/experimentInsight';
import type { ProviderKeyInput } from '../shared/executionBackendIpc';
import { ExecutionBackendApiError } from './api';
import type { CreateRunInput, Run, WorkflowVersion } from '../shared/protocol';
import { type RemoteWorkflowTransfer, importWorkflow, stillImported } from '../observability/workflowImport';
import { probeInsight, readInitialUserMessage } from '../observability/insightService';
import { isQueryPreview } from '../shared/run';
import type { InsightTarget } from '../observability/insightView';
import { subscribeExecutionEvents, unsubscribeExecutionEvents } from './events';
import {
  executionWorkspaceSignal,
  getRun,
  getWorkflowRunDetails,
  getSessionRunDetails,
  isSessionRun,
  stopStandaloneSession,
  isRemoteBackend,
  getRunGraph,
  getRunSessions,
  importSessionToInsight,
  injectSessionPrompt,
  listRuns,
  pluginEnabled,
  getHandoff,
  changeHandoff,
  getSessionRuntime,
  listSessionModels,
  sendSessionReply,
  setSessionPaused,
  startWorkflowRun,
  startSessionRun,
  stopRun,
  listProviders,
  saveProviders,
  deleteProvider,
  activateProvider,
  testProvider,
  testProviderKey,
} from './http';

async function readyForExperimentInsight(target: InsightTarget, signal: AbortSignal): Promise<boolean> {
  try {
    await target.ensureReady();
    signal.throwIfAborted();
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

export function registerExecutionBackendIpc(
  isWorkbench: (sender: WebContents) => boolean,
  prepareRun: (input: CreateRunInput) => Promise<CreateRunInput>,
  insightTarget: () => InsightTarget,
  localWorkspaceRoot: () => string | undefined,
  workflowVersionLookup: () => NonNullable<Parameters<typeof getRun>[1]>,
  rememberWorkflowVersion: (workDir: string, programRef: string, version: WorkflowVersion) => Promise<void>,
  remoteEvidence: () => RemoteEvidence,
  workflowTransfer: (workspaceId: string) => RemoteWorkflowTransfer | undefined,
) {
  const evidence = new RunEvidenceCollector(path.join(app.getPath('userData'), 'run-evidence'), async id =>
    isRemoteBackend() ? undefined : getWorkflowRunDetails(id),
  );
  app.once('before-quit', () => evidence.close());
  const guard = (event: IpcMainInvokeEvent): void => {
    if (!isWorkbench(event.sender) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid workspace caller.');
    }
  };
  ipcMain.handle('workspace:experiment-diff', async (event, id: string, request) => {
    guard(event);
    workflowTransfer(id);
    const host = isRemoteBackend() ? remoteEvidence() : undefined;
    const root = host ? host.git : experimentWorkspace();
    const result = await experimentDiff(root, request, () =>
      host ? host.list(true) : evidence.listExperiments(experimentWorkspace()),
    );
    workflowTransfer(id);
    return result;
  });
  ipcMain.handle('execution:delete-local-experiment', async (event, id: string, experimentId: string) => {
    guard(event);
    workflowTransfer(id);
    return evidence.deleteLocalExperiment(experimentWorkspace(), experimentId);
  });
  ipcMain.handle('execution:list-local-experiments', (event, summariesOnly = false) => {
    guard(event);
    if (isRemoteBackend()) return remoteEvidence().list(summariesOnly);
    const root = localWorkspaceRoot();
    return root ? evidence.listExperiments(root) : [];
  });
  ipcMain.handle('execution:get-run-evidence', (event, runId: string, createdAt: string) => {
    guard(event);
    if (isRemoteBackend()) return remoteEvidence().read(runId, createdAt);
    const root = localWorkspaceRoot();
    return root ? evidence.read(root, runId, createdAt) : undefined;
  });
  ipcMain.handle('execution:save-experiment', (event, runId: string, createdAt: string) => {
    guard(event);
    if (isRemoteBackend()) return remoteEvidence().save(runId, createdAt);
    const root = localWorkspaceRoot();
    if (!root) throw new Error('Open a workspace before saving an experiment.');
    return evidence.saveManual(root, runId, createdAt, isSessionRun(runId) ? getSessionRunDetails : undefined);
  });
  ipcMain.handle('execution:retry-experiment', (event, runId: string, createdAt: string) => {
    guard(event);
    if (isRemoteBackend()) return remoteEvidence().retry(runId, createdAt);
    const root = localWorkspaceRoot();
    if (!root) throw new Error('Experiment recovery requires a local workspace.');
    return evidence.retryExperiment(root, runId, createdAt);
  });
  ipcMain.handle(
    'execution:commit-experiment',
    (event, runId: string, createdAt: string, message: string, experimentId?: string) => {
      guard(event);
      if (isRemoteBackend()) return remoteEvidence().commit(runId, createdAt, message, experimentId);
      const root = localWorkspaceRoot();
      if (!root) throw new Error('Experiment commits require a local workspace.');
      return evidence.commitExperiment(root, runId, createdAt, message, false, experimentId);
    },
  );
  function experimentWorkspace(): string {
    const root = localWorkspaceRoot();
    if (!root || isRemoteBackend()) throw new Error('Sharing experiments requires a local workspace.');
    return root;
  }
  ipcMain.handle('execution:experiment-remotes', event => {
    guard(event);
    if (isRemoteBackend()) return remoteEvidence().remotes();
    return listProjectGitRemotes(experimentWorkspace());
  });
  ipcMain.handle(
    'execution:preview-experiment',
    (event, runId: string, createdAt: string, remote: string, experimentId?: string) => {
      guard(event);
      if (isRemoteBackend()) return remoteEvidence().share(runId, createdAt, remote, experimentId);
      const root = experimentWorkspace();
      return evidence.shareExperiment(
        root,
        runId,
        createdAt,
        remote,
        () => getRun(runId, workflowVersionLookup()),
        () => experimentWorkspace() === root,
        undefined,
        experimentId,
      );
    },
  );
  ipcMain.handle(
    'execution:share-experiment',
    (
      event,
      runId: string,
      createdAt: string,
      remote: string,
      confirmation: ExperimentShareConfirmation,
      experimentId?: string,
    ) => {
      guard(event);
      if (!confirmation) throw new Error('Review and confirm the sharing preview first.');
      if (isRemoteBackend()) return remoteEvidence().share(runId, createdAt, remote, experimentId, confirmation);
      const root = experimentWorkspace();
      return evidence.shareExperiment(
        root,
        runId,
        createdAt,
        remote,
        () => getRun(runId, workflowVersionLookup()),
        () => experimentWorkspace() === root,
        confirmation,
        experimentId,
      );
    },
  );
  ipcMain.handle(
    'execution:experiment-insight-details',
    async (event, remote: string, id: string, tip: string, retry = false) => {
      guard(event);
      const root = isRemoteBackend() ? remoteEvidence().git : experimentWorkspace();
      const signal = executionWorkspaceSignal();
      const record = await getFetchedSharedExperiment(root, remote, id, tip);
      signal.throwIfAborted();
      if (record.insight) {
        const target = insightTarget();
        if (retry === true && !(await readyForExperimentInsight(target, signal))) {
          return { status: 'unavailable', canUpload: false };
        }
        const status = await getExperimentInsightStatus(target.url, record.insight, signal);
        return { status, canUpload: false };
      }
      if (record.insightUnreadable) return { status: 'unavailable', canUpload: false };
      const canUpload = typeof root === 'string' && Boolean(await evidence.authoredExperiment(root, record.report));
      signal.throwIfAborted();
      return { status: 'not-uploaded', canUpload };
    },
  );
  ipcMain.handle('execution:prepare-experiment-insight', async (event, remote: string, id: string, tip: string) => {
    guard(event);
    const root = experimentWorkspace();
    const signal = executionWorkspaceSignal();
    const record = await getFetchedSharedExperiment(root, remote, id, tip);
    const local = await evidence.authoredExperiment(root, record.report);
    if (!local || record.insight || record.insightUnreadable) {
      throw new Error('Choose an experiment you shared without an Insight reference.');
    }
    signal.throwIfAborted();
    let sessionId = local.runId;
    if (!local.sessionEnded) {
      const sessions = await getRunSessions(local.runId);
      const member = sessions.find(session => session.role === 'executor') ?? sessions[0];
      if (!member) throw new Error('This workflow run has no recorded session to upload.');
      sessionId = member.session_id;
    }
    const submitter = await git(root, ['config', '--get', 'user.name']).catch(() => '');
    signal.throwIfAborted();
    return { sessionId, submitter };
  });
  ipcMain.handle(
    'execution:upload-experiment-insight',
    async (event, remote: string, id: string, tip: string, sessionId: string, submitter: string) => {
      guard(event);
      const root = experimentWorkspace();
      const signal = executionWorkspaceSignal();
      const record = await getFetchedSharedExperiment(root, remote, id, tip);
      const local = await evidence.authoredExperiment(root, record.report);
      if (!local || record.insight || record.insightUnreadable) {
        throw new Error('Choose an experiment you shared without an Insight reference.');
      }
      signal.throwIfAborted();
      const destination = await sharingDestination(root, remote);
      const validSession = local.sessionEnded
        ? sessionId === local.runId
        : (await getRunSessions(local.runId)).some(session => session.session_id === sessionId);
      if (!validSession) throw new Error('The selected session no longer belongs to this experiment.');
      const target = insightTarget();
      await target.ensureReady();
      signal.throwIfAborted();
      const reference = await uploadExperimentInsight(
        target.url,
        id,
        submitter,
        () => importSessionToInsight(sessionId, target.url, true),
        signal,
        () => assertLiveSharedExperiment(root, remote, record, destination, signal),
      );
      try {
        return await updateSharedExperimentInsight(root, remote, record, reference, signal, destination);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.message.includes('AXCOR_EXPERIMENT_CONFLICT')) throw error;
        throw new Error(
          'AXCOR_EXPERIMENT_INSIGHT_LINK_FAILED: ' +
            'Insight upload completed, but the project reference could not be saved.',
        );
      }
    },
  );
  ipcMain.handle(
    'execution:open-experiment-insight',
    async (event, remote: string, id: string, tip: string, subject?: 'score') => {
      guard(event);
      const signal = executionWorkspaceSignal();
      const record = await getFetchedSharedExperiment(
        isRemoteBackend() ? remoteEvidence().git : experimentWorkspace(),
        remote,
        id,
        tip,
      );
      signal.throwIfAborted();
      if (subject === 'score' ? !record.report.scoreSnapshot : !record.insight) return { status: 'not-uploaded' };
      const target = insightTarget();
      if (!(await readyForExperimentInsight(target, signal))) return { status: 'unavailable' };
      return subject === 'score'
        ? openExperimentScore(target.url, record.report, signal)
        : openExperimentInsight(target.url, record.insight!, signal);
    },
  );
  ipcMain.handle('execution:start-run', async (_event, input: CreateRunInput) => {
    const prepared = await prepareRun(input);
    const remote = isRemoteBackend();
    if (remote && prepared.evidence) return remoteEvidence().start(prepared, rememberWorkflowVersion);
    try {
      if (prepared.evidence) {
        const sameLocalWorkspace = (): boolean =>
          !isRemoteBackend() && prepared.workspacePath === localWorkspaceRoot();
        return await evidence.start(
          prepared,
          async (isolated, accepted, version) => {
            if (!sameLocalWorkspace()) throw new ExecutionBackendApiError(409, 'The active workspace changed.');
            if (isolated.workspacePath && isolated.programPath) {
              await rememberWorkflowVersion(isolated.workspacePath, isolated.programPath, version);
              if (!sameLocalWorkspace()) throw new ExecutionBackendApiError(409, 'The active workspace changed.');
            }
            return isolated.runtime === 'session'
              ? startSessionRun(isolated, accepted)
              : startWorkflowRun(isolated, accepted, workflowVersionLookup());
          },
          async id => (sameLocalWorkspace() ? getSessionRunDetails(id) : undefined),
        );
      }
      return await (prepared.runtime === 'session'
        ? startSessionRun(prepared)
        : startWorkflowRun(prepared, undefined, workflowVersionLookup()));
    } catch (error) {
      if (remote && (!(error instanceof ExecutionBackendApiError) || error.status === 0 || error.status >= 500)) {
        throw new Error('AXCOR_RUN_UNCERTAIN: Check the remote run list before submitting again.');
      }
      throw error;
    }
  });
  ipcMain.handle('execution:list-runs', async () => {
    const directories = isRemoteBackend() ? new Map<Run, string>() : undefined;
    const runs = await listRuns(workflowVersionLookup(), directories);
    if (directories) await remoteEvidence().recover(directories);
    return runs;
  });
  ipcMain.handle('execution:get-run', (_event, runId: string) => getRun(runId, workflowVersionLookup()));
  ipcMain.handle('execution:stop-run', async (_event, runId: string) => {
    const root = localWorkspaceRoot();
    if (isRemoteBackend() && isSessionRun(runId) && (await remoteEvidence().endSession(runId))) return;
    if (root && !isRemoteBackend() && isSessionRun(runId)) {
      const session = await getSessionRunDetails(runId);
      if (
        session.id === runId &&
        (await evidence.endSession(root, session, () => {
          if (isRemoteBackend() || root !== localWorkspaceRoot()) {
            throw new ExecutionBackendApiError(409, 'The active workspace changed.');
          }
          return stopStandaloneSession(runId);
        }))
      )
        return;
    }
    return stopRun(runId);
  });
  ipcMain.handle('execution:rollback-nodes', (_event, ...args: Parameters<typeof rollbackNodes>) =>
    rollbackNodes(...args),
  );
  ipcMain.handle('execution:get-run-graph', (_event, runId: string) => getRunGraph(runId));
  ipcMain.handle('execution:get-run-sessions', (_event, runId: string) => getRunSessions(runId));
  ipcMain.handle('execution:inject-prompt', (_event, runId: string, sessionId: string, prompt: string) =>
    injectSessionPrompt(runId, sessionId, prompt),
  );
  ipcMain.handle('execution:set-session-paused', (_event, sessionId: string, paused: boolean) =>
    setSessionPaused(sessionId, paused),
  );
  ipcMain.handle('execution:send-session-reply', (_event, sessionId: string, text: string) =>
    sendSessionReply(sessionId, text),
  );
  type ImportTask = ReturnType<typeof importWorkflow>;
  const imports = new WeakMap<AbortSignal, Map<string, ImportTask>>();
  async function scoreRun(
    event: IpcMainInvokeEvent,
    workspaceId: string,
    id: string,
    createdAt: string,
    replace: boolean,
    experimentId?: string,
  ) {
    guard(event);
    const signal = executionWorkspaceSignal();
    const target = insightTarget();
    const task = imports.get(signal)?.get(JSON.stringify([workspaceId, target.url, id, createdAt]));
    if (!task) throw new Error('请先导入当前工作区的完整运行');
    workflowTransfer(workspaceId);
    const binding = await task;
    if (!binding.complete || !(await stillImported(binding, target.url, signal)))
      throw new Error('评测证据不完整，请重新导入。');
    const score = await readWorkflowScore(
      target.url,
      id,
      binding.members.map(m => m.sessionId),
      signal,
    );
    const snapshot = snapshotWorkflowScore(score, binding.run);
    signal.throwIfAborted();
    if (snapshot) {
      if (isRemoteBackend()) await remoteEvidence().saveScore(snapshot, replace, experimentId);
      else {
        const directory = localWorkspaceRoot();
        if (!directory) throw new Error('The active workspace changed.');
        await evidence.saveScore(directory, snapshot, replace, experimentId);
      }
    }
    signal.throwIfAborted();
    return { score, snapshot };
  }
  ipcMain.handle(
    'execution:workflow-score',
    async (event, workspaceId: string, id: string, createdAt: string) =>
      (await scoreRun(event, workspaceId, id, createdAt, false)).score,
  );
  ipcMain.handle(
    'execution:update-experiment-score',
    async (event, workspaceId: string, id: string, createdAt: string, experimentId: string) => {
      if (typeof experimentId !== 'string' || !/^[0-9a-f]{64}$/.test(experimentId))
        throw new Error('Invalid experiment.');
      const { snapshot } = await scoreRun(event, workspaceId, id, createdAt, true, experimentId);
      if (!snapshot) throw new Error('Insight 未提供有效总分，已保留原快照。');
      return snapshot;
    },
  );
  async function importRun(event: IpcMainInvokeEvent, workspaceId: string, id: string, createdAt: string) {
    guard(event);
    const remote = workflowTransfer(workspaceId);
    const signal = executionWorkspaceSignal();
    const target = insightTarget();
    await target.ensureReady();
    signal.throwIfAborted();
    const bindings = imports.get(signal) ?? new Map<string, ImportTask>();
    imports.set(signal, bindings);
    const key = JSON.stringify([workspaceId, target.url, id, createdAt]);
    const existing = bindings.get(key);
    const task = (async () => {
      if (existing) {
        const cached = await existing;
        if (cached.complete && (await stillImported(cached, target.url, signal))) return cached;
      }
      return importWorkflow(
        id,
        createdAt,
        target.url,
        signal,
        progress => {
          if (!signal.aborted && !event.sender.isDestroyed())
            event.sender.send('execution:workflow-progress', id, progress);
        },
        remote,
      );
    })();
    bindings.set(key, task);
    try {
      const { runId, members, complete } = await task;
      signal.throwIfAborted();
      if (!complete && bindings.get(key) === task) bindings.delete(key);
      return { runId, members, complete };
    } catch (error) {
      if (bindings.get(key) === task) bindings.delete(key);
      throw error;
    }
  }
  ipcMain.handle('execution:import-workflow', importRun);
  ipcMain.handle('execution:session-prompt', async (event, id: string, createdAt: string, preview: string) => {
    guard(event);
    if (!isSessionRun(id) || !isQueryPreview(preview)) return;
    const signal = executionWorkspaceSignal();
    const session = await getSessionRunDetails(id);
    signal.throwIfAborted();
    if (
      session.id !== id ||
      !session.native_session_id ||
      (session.created_at_iso || session.created_at) !== createdAt
    )
      return;
    return readInitialUserMessage(insightTarget().url, session.native_session_id, preview, signal);
  });
  ipcMain.handle('execution:import-to-insight', async (_event, sessionId: string) => {
    const target = insightTarget();
    await target.ensureReady();
    return importSessionToInsight(sessionId, target.url);
  });
  ipcMain.handle('execution:insight-status', async () => {
    const { url } = insightTarget();
    return { running: await probeInsight(url), port: Number(new URL(url).port) };
  });
  ipcMain.handle('execution:list-providers', () => listProviders());
  ipcMain.handle('execution:breather', event => {
    guard(event);
    return pluginEnabled('breather');
  });
  ipcMain.handle('execution:session-traceback', (event, id?: string) => {
    guard(event);
    return getSessionTraceback(id);
  });
  ipcMain.handle('execution:set-session-traceback', (event, enabled: boolean) => {
    guard(event);
    return setSessionTracebackEnabled(enabled);
  });
  ipcMain.handle('execution:checkpoint-files', (event, ref, path) => {
    guard(event);
    return listCheckpointFiles(ref, path);
  });
  ipcMain.handle('execution:checkpoint-file', (event, ref, path) => {
    guard(event);
    return readCheckpointFile(ref, path);
  });
  ipcMain.handle('execution:replay-session', (event, ref, runtime) => {
    guard(event);
    return replaySession(ref, runtime);
  });
  ipcMain.handle('execution:handoff', (_event, id: string) => getHandoff(id));
  ipcMain.handle('execution:change-handoff', (_event, id: string, action) => changeHandoff(id, action));
  ipcMain.handle('execution:session-runtime', (_event, id: string) => getSessionRuntime(id));
  ipcMain.handle('execution:list-session-models', (_event, runtime?: string) => listSessionModels(runtime));
  ipcMain.handle('execution:save-providers', (_event, keys: ProviderKeyInput[]) => saveProviders(keys));
  ipcMain.handle('execution:delete-provider', (_event, providerIndex: number) => deleteProvider(providerIndex));
  ipcMain.handle('execution:activate-provider', (_event, providerIndex: number) => activateProvider(providerIndex));
  ipcMain.handle('execution:test-provider', (_event, providerIndex: number) => testProvider(providerIndex));
  ipcMain.handle(
    'execution:test-provider-key',
    (_event, key: string, model: string, baseUrl: string, runtime: string | undefined) =>
      testProviderKey(key, model, baseUrl, runtime),
  );
  ipcMain.on('execution:subscribe-events', (_event, runId: string) => subscribeExecutionEvents(runId));
  ipcMain.on('execution:unsubscribe-events', (_event, runId: string) => unsubscribeExecutionEvents(runId));
  async function scoreOptimization(event: IpcMainInvokeEvent, workspaceId: string, id: string, createdAt: string) {
    const imported = await importRun(event, workspaceId, id, createdAt);
    if (!imported.complete || imported.runId !== id) throw Error('Incomplete verification evidence');
    await scoreRun(event, workspaceId, id, createdAt, false);
  }
  return { evidence, scoreOptimization };
}
