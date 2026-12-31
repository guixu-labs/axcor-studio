import { readPersonalBaseline } from './shared/personalBaseline';
import { contextBridge, ipcRenderer } from 'electron';
import type { RunEvent } from './shared/protocol';
import type { ExecutionBackendBridge } from './shared/executionBackendIpc';
import type { WorkspaceBridge, WorkspaceFileChange } from './shared/workspace';
import type { StartupBridge, StartupState } from './shared/startup';
import type { CollaborationBridge } from './shared/collaboration';

const startup: StartupBridge = {
  supportsSshPassword: process.platform !== 'win32',
  close: () => {
    ipcRenderer.send('startup:close');
  },
  previousLocal: () => ipcRenderer.invoke('startup:previous-local'),
  switchWorkspace: (destination, root) => ipcRenderer.invoke('startup:switch', destination, root),
  browseRemote: path => ipcRenderer.invoke('startup:browse-remote', path),
  initialWorkspace: () => ipcRenderer.invoke('startup:initial-workspace'),
  recentWorkspaces: () => ipcRenderer.invoke('startup:recent'),
  chooseLocal: recentRoot => ipcRenderer.invoke('startup:choose-local', recentRoot),
  chooseRemote: english => ipcRenderer.invoke('startup:choose-remote', english),
  submitRemote: (config, password) => ipcRenderer.invoke('startup:remote-submit', config, password),
  resizeRemote: height => {
    ipcRenderer.send('startup:remote-resize', height);
  },
  run: (choice, retry) => ipcRenderer.invoke('startup:run', choice, retry),
  onProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state: StartupState): void => listener(state);
    ipcRenderer.on('startup:progress', handler);
    return () => {
      ipcRenderer.removeListener('startup:progress', handler);
    };
  },
  splashLoaded: () => {
    ipcRenderer.send('startup:splash-loaded');
  },
  workbenchLoaded: error => {
    ipcRenderer.send('startup:workbench-loaded', error);
  },
  onWorkbenchFailed: listener => {
    const handler = (_event: Electron.IpcRendererEvent, message: string): void => listener(message);
    ipcRenderer.on('startup:workbench-failed', handler);
    return () => {
      ipcRenderer.removeListener('startup:workbench-failed', handler);
    };
  },
};
contextBridge.exposeInMainWorld('startup', startup);

contextBridge.exposeInMainWorld('setNativeColorScheme', (scheme: 'light' | 'dark') => {
  ipcRenderer.send('appearance:color-scheme', scheme);
});

const workbench: WorkspaceBridge = {
  browseDockerDirectory: (target, id, path, password) =>
    ipcRenderer.invoke('workspace:docker-directory', target, id, path, password),
  listDockerContainers: (target, password) => ipcRenderer.invoke('workspace:docker-containers', target, password),
  listSshHosts: () => ipcRenderer.invoke('workspace:ssh-hosts'),
  saveSshHost: entry => ipcRenderer.invoke('workspace:ssh-host-save', entry),
  reconnect: () => ipcRenderer.invoke('workspace:reconnect'),
  getWorkspace: () => ipcRenderer.invoke('workspace:get'),
  experimentDiff: (id, request) => ipcRenderer.invoke('workspace:experiment-diff', id, request),
  listSharedExperiments: (id, remote) => ipcRenderer.invoke('workspace:list-shared-experiments', id, remote),
  readSharedExperimentFile: (id, remote, experiment, tip, file) =>
    ipcRenderer.invoke('workspace:read-shared-experiment-file', id, remote, experiment, tip, file),
  listVersions: (id, identifyProject) => ipcRenderer.invoke('workspace:list-versions', id, identifyProject),
  initWorkspaceGit: id => ipcRenderer.invoke('workspace:init-git', id),
  pullWorkspaceBranch: (id, remote, branch, head) =>
    ipcRenderer.invoke('workspace:pull-branch', id, remote, branch, head),
  fetchWorkspaceVersions: (id, remote) => ipcRenderer.invoke('workspace:fetch-versions', id, remote),
  pushWorkspaceVersion: (id, remote, kind, name, expected) =>
    ipcRenderer.invoke('workspace:push-version', id, remote, kind, name, expected),
  checkoutVersion: (id, kind, name, remote, expectedCommit) =>
    ipcRenderer.invoke('workspace:checkout-version', id, kind, name, remote, expectedCommit),
  commitFiles: (id, commit) => ipcRenderer.invoke('workspace:commit-files', id, commit),
  commitDiff: (id, commit, file) => ipcRenderer.invoke('workspace:commit-diff', id, commit, file),
  previewGitChange: (id, selection) => ipcRenderer.invoke('workspace:git-preview', id, selection),
  applyGitChange: (id, change) => ipcRenderer.invoke('workspace:git-change', id, change),
  stageWorkspaceChanges: id => ipcRenderer.invoke('workspace:stage-changes', id),
  commitWorkspaceVersion: (id, message, branch, tag, snapshot) =>
    ipcRenderer.invoke('workspace:commit-version', id, message, branch, tag, snapshot),
  listTree: (id, directory) => ipcRenderer.invoke('workspace:list-tree', id, directory),
  listWorkflowFiles: id => ipcRenderer.invoke('workspace:list-workflows', id),
  createWorkflowFile: (id, file, content) => ipcRenderer.invoke('workspace:create-workflow', id, file, content),
  showEntryMenu: (id, file, position, labels) =>
    ipcRenderer.invoke('workspace:show-entry-menu', id, file, position, labels),
  mutateEntry: (id, entry, mutation) => ipcRenderer.invoke('workspace:mutate-entry', id, entry, mutation),
  readFile: (id, file) => ipcRenderer.invoke('workspace:read-file', id, file),
  writeFile: (id, file, content, version) => ipcRenderer.invoke('workspace:write-file', id, file, content, version),
  onDisconnected: listener => {
    const handler = (_event: Electron.IpcRendererEvent, id: string): void => listener(id);
    ipcRenderer.on('workspace:disconnected', handler);
    return () => {
      ipcRenderer.removeListener('workspace:disconnected', handler);
    };
  },
  onFilesChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, id: string, change: WorkspaceFileChange): void =>
      listener(id, change);
    ipcRenderer.on('workspace:files-changed', handler);
    return () => {
      ipcRenderer.removeListener('workspace:files-changed', handler);
    };
  },
};
contextBridge.exposeInMainWorld('workbench', workbench);

const executionBackend: ExecutionBackendBridge = {
  startRun: input => ipcRenderer.invoke('execution:start-run', input),
  listRuns: () => ipcRenderer.invoke('execution:list-runs'),
  getRun: runId => ipcRenderer.invoke('execution:get-run', runId),
  deleteLocalExperiment: (id, experimentId) =>
    ipcRenderer.invoke('execution:delete-local-experiment', id, experimentId),
  listLocalExperiments: summariesOnly => ipcRenderer.invoke('execution:list-local-experiments', summariesOnly),
  getRunEvidence: (runId, createdAt) => ipcRenderer.invoke('execution:get-run-evidence', runId, createdAt),
  listExperimentRemotes: () => ipcRenderer.invoke('execution:experiment-remotes'),
  previewExperiment: (runId, createdAt, remote, experimentId) =>
    ipcRenderer.invoke('execution:preview-experiment', runId, createdAt, remote, experimentId),
  shareExperiment: (runId, createdAt, remote, confirmation, experimentId) =>
    ipcRenderer.invoke('execution:share-experiment', runId, createdAt, remote, confirmation, experimentId),
  experimentInsightDetails: (remote, id, tip, retry) =>
    ipcRenderer.invoke('execution:experiment-insight-details', remote, id, tip, retry),
  prepareExperimentInsight: (remote, id, tip) =>
    ipcRenderer.invoke('execution:prepare-experiment-insight', remote, id, tip),
  uploadExperimentInsight: (remote, id, tip, sessionId, submitter) =>
    ipcRenderer.invoke('execution:upload-experiment-insight', remote, id, tip, sessionId, submitter),
  openExperimentInsight: (remote, id, tip, target) =>
    ipcRenderer.invoke('execution:open-experiment-insight', remote, id, tip, target),
  saveExperiment: (runId, createdAt) => ipcRenderer.invoke('execution:save-experiment', runId, createdAt),
  retryExperiment: (runId, createdAt) => ipcRenderer.invoke('execution:retry-experiment', runId, createdAt),
  commitExperiment: (runId, createdAt, message, experimentId) =>
    ipcRenderer.invoke('execution:commit-experiment', runId, createdAt, message, experimentId),
  stopRun: runId => ipcRenderer.invoke('execution:stop-run', runId),
  rollbackNodes: (...args) => ipcRenderer.invoke('execution:rollback-nodes', ...args),
  getRunGraph: runId => ipcRenderer.invoke('execution:get-run-graph', runId),
  getRunSessions: runId => ipcRenderer.invoke('execution:get-run-sessions', runId),
  injectPrompt: (runId, sessionId, prompt) => ipcRenderer.invoke('execution:inject-prompt', runId, sessionId, prompt),
  setSessionPaused: (sessionId, paused) => ipcRenderer.invoke('execution:set-session-paused', sessionId, paused),
  sendSessionReply: (sessionId, text) => ipcRenderer.invoke('execution:send-session-reply', sessionId, text),
  updateExperimentScore: (workspaceId, id, createdAt, experimentId) =>
    ipcRenderer.invoke('execution:update-experiment-score', workspaceId, id, createdAt, experimentId),
  readWorkflowScore: (workspaceId, id, createdAt) =>
    ipcRenderer.invoke('execution:workflow-score', workspaceId, id, createdAt),
  importWorkflow: async (workspaceId, runId, createdAt, onProgress) => {
    const receive = (_event: Electron.IpcRendererEvent, id: string, progress: Parameters<typeof onProgress>[0]) => {
      if (id === runId) onProgress(progress);
    };
    ipcRenderer.on('execution:workflow-progress', receive);
    try {
      return await ipcRenderer.invoke('execution:import-workflow', workspaceId, runId, createdAt);
    } finally {
      ipcRenderer.removeListener('execution:workflow-progress', receive);
    }
  },
  importToInsight: sessionId => ipcRenderer.invoke('execution:import-to-insight', sessionId),
  insightStatus: () => ipcRenderer.invoke('execution:insight-status'),
  listProviders: () => ipcRenderer.invoke('execution:list-providers'),
  breatherEnabled: () => ipcRenderer.invoke('execution:breather'),
  getSessionTraceback: id => ipcRenderer.invoke('execution:session-traceback', id),
  setSessionTracebackEnabled: enabled => ipcRenderer.invoke('execution:set-session-traceback', enabled),
  listCheckpointFiles: (ref, path) => ipcRenderer.invoke('execution:checkpoint-files', ref, path),
  readCheckpointFile: (ref, path) => ipcRenderer.invoke('execution:checkpoint-file', ref, path),
  replaySession: (ref, runtime) => ipcRenderer.invoke('execution:replay-session', ref, runtime),
  getHandoff: id => ipcRenderer.invoke('execution:handoff', id),
  changeHandoff: (id, action) => ipcRenderer.invoke('execution:change-handoff', id, action),
  getSessionRuntime: id => ipcRenderer.invoke('execution:session-runtime', id),
  getSessionPrompt: (id, createdAt, preview) =>
    ipcRenderer.invoke('execution:session-prompt', id, createdAt, preview),
  listSessionModels: runtime => ipcRenderer.invoke('execution:list-session-models', runtime),
  listReviewerModels: () => ipcRenderer.invoke('execution:list-session-models'),
  saveProviders: keys => ipcRenderer.invoke('execution:save-providers', keys),
  deleteProvider: providerIndex => ipcRenderer.invoke('execution:delete-provider', providerIndex),
  activateProvider: providerIndex => ipcRenderer.invoke('execution:activate-provider', providerIndex),
  testProvider: providerIndex => ipcRenderer.invoke('execution:test-provider', providerIndex),
  testProviderKey: (key, model, baseUrl, runtime) =>
    ipcRenderer.invoke('execution:test-provider-key', key, model, baseUrl, runtime),
  subscribeRunEvents: (runId, listener) => {
    const handler = (_event: Electron.IpcRendererEvent, runEvent: RunEvent): void => {
      if (runEvent.runId === runId) listener(runEvent);
    };
    ipcRenderer.on('execution:event', handler);
    ipcRenderer.send('execution:subscribe-events', runId);
    return () => {
      ipcRenderer.removeListener('execution:event', handler);
      ipcRenderer.send('execution:unsubscribe-events', runId);
    };
  },
};
contextBridge.exposeInMainWorld('executionBackend', executionBackend);

contextBridge.exposeInMainWorld('insight', {
  show: (
    path: string,
    bounds: { x: number; y: number; width: number; height: number },
    isDark: boolean,
  ): Promise<void> => ipcRenderer.invoke('insight:show', path, bounds, isDark),
  updateBounds: (bounds: { x: number; y: number; width: number; height: number }): Promise<void> =>
    ipcRenderer.invoke('insight:update-bounds', bounds),
  hide: (): Promise<void> => ipcRenderer.invoke('insight:hide'),
  onLoadFailed: (listener: (description: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, description: string): void => listener(description);
    ipcRenderer.on('insight:load-failed', handler);
    return () => {
      ipcRenderer.removeListener('insight:load-failed', handler);
    };
  },
});

ipcRenderer.on('ide-agent:baseline', (event, { project, workflow }: { project: string; workflow: string }) => {
  const [port] = event.ports;
  try {
    port.postMessage({ selected: readPersonalBaseline(window.localStorage, project, workflow) });
  } catch {
    port.postMessage(null);
  } finally {
    port.close();
  }
});

const ideAgent: Window['ideAgent'] = {
  resolveRelatedPatch: token => ipcRenderer.invoke('ide-agent:resolve-related-patch', token),
  verifyNode: (workspaceId, runId, nodeId) => ipcRenderer.invoke('ide-agent:verify-node', workspaceId, runId, nodeId),
  read: () => ipcRenderer.invoke('ide-agent:read'),
  revealKey: endpoint => ipcRenderer.invoke('ide-agent:reveal-key', endpoint),
  decide: (id, token, approved) => ipcRenderer.invoke('ide-agent:decide', id, token, approved),
  invalidate: id => ipcRenderer.invoke('ide-agent:invalidate', id),
  async send(request) {
    let drained!: () => void;
    const complete = new Promise<void>(resolve => {
      drained = resolve;
    });
    const onEnd = (_: Electron.IpcRendererEvent, id: string) => {
      if (id === request.id) drained();
    };
    ipcRenderer.on('ide-agent:drained', onEnd);
    try {
      const status = await ipcRenderer.invoke('ide-agent:send', request);
      if (status === 'done' || status === 'truncated') await complete;
      return status;
    } finally {
      ipcRenderer.removeListener('ide-agent:drained', onEnd);
    }
  },
  stop: id => ipcRenderer.invoke('ide-agent:stop', id),
  subscribe(listener) {
    const handler = (_: Electron.IpcRendererEvent, ...args: Parameters<typeof listener>) => listener(...args);
    ipcRenderer.on('ide-agent:event', handler);
    return () => {
      ipcRenderer.removeListener('ide-agent:event', handler);
    };
  },
  testAndSave: draft => ipcRenderer.invoke('ide-agent:test-save', draft),
};
contextBridge.exposeInMainWorld('ideAgent', ideAgent);

const collaboration: CollaborationBridge = {
  contacts: () => ipcRenderer.invoke('collaboration:contacts'),
  inbox: () => ipcRenderer.invoke('collaboration:inbox'),
  decide: input => ipcRenderer.invoke('collaboration:decide', input),
  answer: (taskId, reply) => ipcRenderer.invoke('collaboration:answer', taskId, reply),
  refresh: taskId => ipcRenderer.invoke('collaboration:refresh', taskId),
  subscribe(listener) {
    const handler = (_: Electron.IpcRendererEvent, task: Parameters<typeof listener>[0]) => listener(task);
    ipcRenderer.on('collaboration:updated', handler);
    return () => {
      ipcRenderer.removeListener('collaboration:updated', handler);
    };
  },
  create: input => ipcRenderer.invoke('collaboration:create', input),
  list: () => ipcRenderer.invoke('collaboration:list'),
  get: taskId => ipcRenderer.invoke('collaboration:get', taskId),
  approveAndSend: (taskId, token) => ipcRenderer.invoke('collaboration:approve-and-send', taskId, token),
  cancel: taskId => ipcRenderer.invoke('collaboration:cancel', taskId),
  captureSnapshot: taskId => ipcRenderer.invoke('collaboration:capture-snapshot', taskId),
};
contextBridge.exposeInMainWorld('collaboration', collaboration);
