import { app, ipcMain } from 'electron';
import path from 'node:path';
import { RunEvidenceCollector } from './runEvidence';
import type { ExperimentShareConfirmation } from '../shared/sharedExperiment';
import { git, listProjectGitRemotes } from '../workflowCheckout';
import { getFetchedSharedExperiment, updateSharedExperimentInsight } from '../sharedExperiments';
import {
  getExperimentInsightStatus,
  openExperimentInsight,
  uploadExperimentInsight,
} from '../observability/experimentInsight';
import type { ProviderKeyInput } from '../shared/executionBackendIpc';
import { ExecutionBackendApiError } from './api';
import type { CreateRunInput, WorkflowVersion } from '../shared/protocol';
import { probeInsight } from '../observability/insightService';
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
  getRunSessions,
  importSessionToInsight,
  injectSessionPrompt,
  listRuns,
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

export function registerExecutionBackendIpc(
  prepareRun: (input: CreateRunInput) => Promise<CreateRunInput>,
  insightTarget: () => InsightTarget,
  localWorkspaceRoot: () => string | undefined,
  workflowVersionLookup: () => NonNullable<Parameters<typeof getRun>[1]>,
  rememberWorkflowVersion: (workDir: string, programRef: string, version: WorkflowVersion) => Promise<void>,
): void {
  const evidence = new RunEvidenceCollector(path.join(app.getPath('userData'), 'run-evidence'), async id =>
    isRemoteBackend() ? undefined : getWorkflowRunDetails(id),
  );
  app.once('before-quit', () => evidence.close());
  ipcMain.handle('execution:get-run-evidence', (_event, runId: string, createdAt: string) => {
    const root = localWorkspaceRoot();
    return root ? evidence.read(root, runId, createdAt) : undefined;
  });
  ipcMain.handle('execution:commit-experiment', (_event, runId: string, createdAt: string, message: string) => {
    const root = localWorkspaceRoot();
    if (!root || isRemoteBackend()) throw new Error('Experiment commits require a local workspace.');
    return evidence.commitExperiment(root, runId, createdAt, message);
  });
  function experimentWorkspace(): string {
    const root = localWorkspaceRoot();
    if (!root || isRemoteBackend()) throw new Error('Sharing experiments requires a local workspace.');
    return root;
  }
  ipcMain.handle('execution:experiment-remotes', () => listProjectGitRemotes(experimentWorkspace()));
  ipcMain.handle('execution:preview-experiment', (_event, runId: string, createdAt: string, remote: string) => {
    const root = experimentWorkspace();
    return evidence.shareExperiment(
      root,
      runId,
      createdAt,
      remote,
      () => getRun(runId, workflowVersionLookup()),
      () => experimentWorkspace() === root,
    );
  });
  ipcMain.handle(
    'execution:share-experiment',
    (_event, runId: string, createdAt: string, remote: string, confirmation: ExperimentShareConfirmation) => {
      if (!confirmation) throw new Error('Review and confirm the sharing preview first.');
      const root = experimentWorkspace();
      return evidence.shareExperiment(
        root,
        runId,
        createdAt,
        remote,
        () => getRun(runId, workflowVersionLookup()),
        () => experimentWorkspace() === root,
        confirmation,
      );
    },
  );
  ipcMain.handle('execution:experiment-insight-details', async (_event, remote: string, id: string, tip: string) => {
    const root = experimentWorkspace();
    const signal = executionWorkspaceSignal();
    const record = await getFetchedSharedExperiment(root, remote, id, tip);
    signal.throwIfAborted();
    if (record.insight) {
      const status = await getExperimentInsightStatus(insightTarget().url, record.insight, signal);
      return { status, canUpload: false };
    }
    if (record.insightUnreadable) return { status: 'unavailable', canUpload: false };
    const canUpload = Boolean(await evidence.authoredExperiment(root, record.report));
    signal.throwIfAborted();
    return { status: 'not-uploaded', canUpload };
  });
  ipcMain.handle('execution:prepare-experiment-insight', async (_event, remote: string, id: string, tip: string) => {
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
    async (_event, remote: string, id: string, tip: string, sessionId: string, submitter: string) => {
      const root = experimentWorkspace();
      const signal = executionWorkspaceSignal();
      const record = await getFetchedSharedExperiment(root, remote, id, tip);
      const local = await evidence.authoredExperiment(root, record.report);
      if (!local || record.insight || record.insightUnreadable) {
        throw new Error('Choose an experiment you shared without an Insight reference.');
      }
      signal.throwIfAborted();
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
        () => importSessionToInsight(sessionId, target.url),
        signal,
      );
      try {
        return await updateSharedExperimentInsight(root, remote, record, reference, signal);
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
  ipcMain.handle('execution:open-experiment-insight', async (_event, remote: string, id: string, tip: string) => {
    const signal = executionWorkspaceSignal();
    const record = await getFetchedSharedExperiment(experimentWorkspace(), remote, id, tip);
    signal.throwIfAborted();
    if (!record.insight) return { status: 'not-uploaded' };
    const target = insightTarget();
    return openExperimentInsight(target.url, record.insight, signal);
  });
  ipcMain.handle('execution:start-run', async (_event, input: CreateRunInput) => {
    const prepared = await prepareRun(input);
    const remote = isRemoteBackend();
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
  ipcMain.handle('execution:list-runs', () => listRuns(workflowVersionLookup()));
  ipcMain.handle('execution:get-run', (_event, runId: string) => getRun(runId, workflowVersionLookup()));
  ipcMain.handle('execution:stop-run', async (_event, runId: string) => {
    const root = localWorkspaceRoot();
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
}
