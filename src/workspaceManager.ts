import { commitFiles, commitDiff, previewGitChange, applyGitChange } from './gitChanges';
import { projectIdentity as localProjectIdentity } from './experimentProject';
import type { RemoteWorkflowTransfer } from './observability/workflowImport';
import { getFetchedSharedExperiment, listSharedExperiments, readSharedExperimentFile } from './sharedExperiments';
import { app, BrowserWindow, clipboard, Menu, dialog, ipcMain, type WebContents } from 'electron';
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { stopAllExecutionPolls } from './executionBackend/events';
import { RemoteEvidence } from './executionBackend/remoteEvidence';
import { executionWorkspaceSignal, setRemoteBackend } from './executionBackend/http';
import type { CreateRunInput, WorkflowVersion } from './shared/protocol';
import {
  DEFAULT_REMOTE_INSIGHT_PORT,
  type RemoteWorkspaceConfig,
  type SshHostEntry,
  type GitChangeRequest,
  type GitSelection,
  type Workspace,
  type WorkspaceCommitResult,
  type WorkspaceFile,
  type WorkspaceEntry,
  type WorkspaceEntryAction,
  type WorkspaceFileChange,
  type WorkspaceVersions,
  type WorkspaceEntryMenuLabels,
  type WorkspaceEntryMutation,
} from './shared/workspace';
import { hideInsight, localInsightTarget, type InsightTarget } from './observability/insightView';
import { listSshHosts, saveSshHost } from './remoteWorkspace/sshConfig';
import { listDockerContainers, readRemoteDirectory, validateContainerId } from './remoteWorkspace/dockerWorkspace';
import { resolveSshPassword, validateSshPassword } from './remoteWorkspace/sshPassword';
import { validateSshTarget, type SshTarget } from './remoteWorkspace/sshTransport';
import { SshWorkspace, validateRemoteConfig, type RemoteWorkspaceScripts } from './remoteWorkspace/sshWorkspace';
import {
  createLocalWorkspaceEntry,
  mutateLocalWorkspaceEntry,
  checkWorkflowContent,
  createWorkflowFile,
  identifyWorkflows,
  listWorkflowFiles,
  listWorkspaceDirectory,
  type WorkspaceNode,
} from './workspaceFiles';
import {
  checkoutWorkspaceVersion,
  commitWorkspaceVersion,
  fetchProjectGitRemote,
  initWorkspaceGit,
  listWorkspaceVersions,
  pullWorkspaceBranch,
  pushProjectGitRef,
  stageWorkspaceChanges,
  tagsForCommit,
} from './workflowCheckout';

function localWorkspace(root: string): Workspace {
  return { kind: 'local', id: 'local:' + root, root };
}

function experimentSource(config: RemoteWorkspaceConfig) {
  return {
    environment: config.container ? 'docker' : 'ssh',
    scope: [config.host, config.sshPort, config.container?.id],
  };
}

function remoteProject(session: SshWorkspace, config: RemoteWorkspaceConfig) {
  return session
    .request<string>('experiment', { operation: 'identity', ...experimentSource(config) })
    .catch(() => undefined);
}

function remoteWorkspaceId(config: RemoteWorkspaceConfig): string {
  return (
    'ssh:' +
    JSON.stringify([
      config.host,
      config.root,
      config.controllerPort,
      config.insightPort ?? DEFAULT_REMOTE_INSIGHT_PORT,
      config.sshPort,
      ...(config.container ? [config.container.id] : []),
    ])
  );
}

export class WorkspaceManager {
  private current?: Workspace;
  private locked = false;
  private ssh?: SshWorkspace;
  private changing = false;
  private closed = false;
  private connectionAttempt = 0;
  private connecting?: AbortController;
  private remoteCredentials?: { target: SshTarget; password: string };

  constructor(
    private readonly remoteScripts: RemoteWorkspaceScripts,
    private readonly notifyDisconnect: (id: string) => void,
    private readonly notifyFilesChanged: (id: string, change: WorkspaceFileChange) => void,
  ) {}

  get workspace(): Workspace | undefined {
    return this.current;
  }

  private assertCurrent(id: string): Workspace {
    if (this.current?.id !== id) throw new Error('The active workspace changed.');
    return this.current;
  }

  private localPath(root: string, file: string): string {
    const candidate = path.resolve(root, file);
    const relative = path.relative(root, candidate);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('File is outside the selected workspace.');
    }
    return candidate;
  }

  private async change<T>(action: () => Promise<T>): Promise<T> {
    if (this.changing || this.closed) throw new Error('Workspace connection is busy.');
    this.changing = true;
    try {
      return await action();
    } finally {
      this.changing = false;
    }
  }

  choose(recentRoot?: string): Promise<Workspace | undefined> {
    return this.change(async () => {
      if (this.locked) throw new Error('The workspace is fixed for this window.');
      let root = recentRoot;
      if (root === undefined) {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
        root = result.canceled ? undefined : result.filePaths[0];
      } else if (!(await fs.stat(root).catch(() => undefined))?.isDirectory()) {
        return undefined;
      }
      if (!root || this.closed) return undefined;
      const next = localWorkspace(root);
      const switched = this.current?.id !== next.id;
      if (switched) {
        const previous = this.ssh;
        this.ssh = undefined;
        this.current = next;
        stopAllExecutionPolls();
        hideInsight();
        setRemoteBackend(false, undefined, true);
        previous?.close();
      }
      return next;
    });
  }

  async currentRemoteDirectory(sender: WebContents, path: string, mode: 'list' | 'check') {
    const workspace = this.current;
    if (workspace?.kind !== 'ssh' || typeof path !== 'string' || !path.startsWith('/'))
      throw new Error('Enter an absolute Linux directory path.');
    const config = workspace.config;
    if (path !== '/' && validateRemoteConfig({ ...config, root: path }).root !== path)
      throw new Error('Invalid remote directory.');
    const result = await this.remoteDirectory(
      sender,
      config,
      config.container?.id,
      path,
      mode,
      config.authentication === 'password' ? this.remoteCredentials?.password : undefined,
    );
    this.assertCurrent(workspace.id);
    return result;
  }

  private async remoteDirectory(
    sender: WebContents,
    input: SshTarget,
    id: string | undefined,
    path: string,
    mode: 'check' | 'browse' | 'list',
    password?: string,
  ) {
    const target = validateSshTarget(input);
    const cancel = new AbortController();
    const abort = (): void => cancel.abort();
    sender.once('destroyed', abort);
    try {
      const auth =
        password === undefined
          ? undefined
          : await resolveSshPassword(target, password, this.remoteScripts.sshAskpass, cancel.signal);
      return await readRemoteDirectory(
        target,
        id,
        path,
        mode,
        this.remoteScripts.dockerDirectory,
        cancel.signal,
        auth,
      );
    } finally {
      sender.off('destroyed', abort);
    }
  }

  async prepareRemote(
    sender: WebContents,
    input: RemoteWorkspaceConfig,
    password?: string,
  ): Promise<RemoteWorkspaceConfig> {
    const config = validateRemoteConfig(input);
    if (config.container) {
      await this.remoteDirectory(
        sender,
        config,
        config.container.id,
        config.root,
        'check',
        config.authentication === 'password' ? validateSshPassword(password) : undefined,
      );
      if (sender.isDestroyed()) throw new Error('Remote workspace window closed.');
    }
    this.remoteCredentials =
      config.authentication === 'password'
        ? { target: validateSshTarget(config), password: validateSshPassword(password) }
        : undefined;
    return config;
  }

  connect(input: RemoteWorkspaceConfig, onStarting?: () => void): Promise<Workspace> {
    return this.change(async () => {
      const attempt = ++this.connectionAttempt;
      const config = validateRemoteConfig(input);
      const id = remoteWorkspaceId(config);
      if (this.locked && this.current?.id !== id) throw new Error('The workspace is fixed for this window.');
      const connecting = new AbortController();
      this.connecting = connecting;
      const credentials = this.remoteCredentials;
      const password =
        credentials?.target.host === config.host && credentials.target.sshPort === config.sshPort
          ? credentials.password
          : undefined;
      const session = await SshWorkspace.connect(
        config,
        this.remoteScripts,
        disconnected => {
          const workspace = this.current;
          if (this.ssh !== disconnected || workspace?.kind !== 'ssh') return;
          this.ssh = undefined;
          this.current = { ...workspace, connected: false };
          setRemoteBackend(true);
          hideInsight();
          this.notifyDisconnect(workspace.id);
        },
        onStarting,
        connecting.signal,
        password,
      ).finally(() => {
        this.connecting = undefined;
      });
      const projectIdentity = await remoteProject(session, config);
      if (!session.connected) throw new Error('SSH disconnected while identifying the remote project.');
      if (this.closed || attempt !== this.connectionAttempt) {
        session.close();
        throw new Error('Workbench is closing.');
      }
      if (
        this.locked &&
        this.current?.kind === 'ssh' &&
        this.current.projectIdentity &&
        this.current.projectIdentity !== projectIdentity
      ) {
        session.close();
        throw new Error('The remote project identity changed or could not be verified. Open a new workspace.');
      }
      const switched =
        this.current?.id !== id || (this.current?.kind === 'ssh' && this.current.projectIdentity !== projectIdentity);
      const previous = this.ssh;
      this.ssh = session;
      session.onFilesChanged = change => {
        if (this.ssh === session && this.current) this.notifyFilesChanged(this.current.id, change);
      };
      this.current = { kind: 'ssh', id, root: config.root, config, connected: true, projectIdentity };
      if (switched) stopAllExecutionPolls();
      hideInsight();
      setRemoteBackend(true, session.url, switched);
      previous?.close();
      return this.current;
    });
  }

  private collector?: { signal: AbortSignal; id: string; value: RemoteEvidence };

  remoteEvidence(): RemoteEvidence {
    const workspace = this.current;
    if (workspace?.kind !== 'ssh') throw new Error('Open a remote workspace first.');
    const { id, root, config } = workspace;
    const signal = executionWorkspaceSignal();
    if (this.collector?.signal === signal && this.collector.id === id) return this.collector.value;
    const value = new RemoteEvidence(root, (operation, fields) => {
      signal.throwIfAborted();
      this.assertCurrent(id);
      return this.remote(id, 'experiment', {
        operation,
        ...fields,
        ...experimentSource(config),
        projectIdentity: workspace.projectIdentity,
      });
    });
    this.collector = { signal, id, value };
    return value;
  }

  private async remote<T>(id: string, action: string, fields?: Record<string, unknown>): Promise<T> {
    const session = this.ssh;
    if (!session?.connected) throw new Error('SSH workspace is disconnected. Reconnect and retry.');
    const result = await session.request<T>(action, fields);
    this.assertCurrent(id);
    if (session !== this.ssh) throw new Error('SSH connection changed. Retry the operation.');
    return result;
  }

  async list(id: string, directory = ''): Promise<WorkspaceNode[]> {
    const workspace = this.assertCurrent(id);
    if (workspace.kind === 'ssh') return this.remote(id, 'list', { path: directory });
    const localDirectory = directory ? path.relative(workspace.root, this.localPath(workspace.root, directory)) : '';
    return listWorkspaceDirectory(workspace.root, localDirectory.split(path.sep).join('/'));
  }

  async mutateEntry(id: string, entry: WorkspaceEntry, mutation: WorkspaceEntryMutation): Promise<void> {
    const workspace = this.assertCurrent(id);
    const { path: file, type } = entry;
    if (type !== 'file' && type !== 'dir') throw new Error('Invalid workspace entry type.');
    if (mutation.kind === 'create') {
      if (workspace.kind === 'ssh') await this.remote(id, 'create', { path: file, type });
      else await createLocalWorkspaceEntry(workspace.root, entry);
      return;
    }
    if (mutation.kind !== 'rename' && mutation.kind !== 'delete') throw new Error('Invalid file action.');
    const name = mutation.kind === 'rename' ? mutation.name : undefined;
    if (
      mutation.kind === 'rename' &&
      (typeof name !== 'string' ||
        !name.trim() ||
        name === '.' ||
        name === '..' ||
        name.includes('/') ||
        name.includes('\\') ||
        name.includes('\0') ||
        (workspace.kind === 'local' && process.platform === 'win32' && /[<>:"|?*]|[. ]$/.test(name)))
    ) {
      throw new Error('Enter a valid file name without a path.');
    }
    if (workspace.kind === 'ssh') {
      await this.remote(id, mutation.kind, { path: file, name, type });
      return;
    }
    const relative = path.relative(workspace.root, this.localPath(workspace.root, file));
    await mutateLocalWorkspaceEntry(workspace.root, { path: relative, type }, name);
  }

  async read(id: string, file: string, related = false): Promise<WorkspaceFile> {
    const workspace = this.assertCurrent(id);
    if (workspace.kind === 'ssh') return this.remote(id, 'read', { path: file, related });
    return { content: await fs.readFile(this.localPath(workspace.root, file), 'utf8') };
  }

  async write(id: string, file: string, content: string, version?: string): Promise<WorkspaceFile> {
    const workspace = this.assertCurrent(id);
    if (workspace.kind === 'ssh') {
      if (!version) throw new Error('Read the remote file before saving it.');
      if (Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024)
        throw new Error('File exceeds the 2 MiB editing limit.');
      return this.remote(id, 'write', { path: file, content, version });
    }
    await fs.writeFile(this.localPath(workspace.root, file), content, 'utf8');
    return { content };
  }

  async prepareRun(input: CreateRunInput): Promise<CreateRunInput> {
    if (this.changing) throw new Error('Workspace connection is busy.');
    const workspace = input.workspaceId ? this.assertCurrent(input.workspaceId) : this.current;
    if (input.evidence) {
      if (!workspace || !input.workspaceId) {
        throw new Error('Run evidence requires a workspace.');
      }
      return { ...input, workspacePath: workspace.root };
    }
    if (workspace?.kind === 'ssh' && !input.workspaceId) throw new Error('A remote workspace ID is required.');
    if (!workspace) throw new Error('Open a workspace before starting a run.');
    if (workspace.kind === 'local') {
      if (input.runtime === 'workflow' && input.programPath) this.localPath(workspace.root, input.programPath);
      return { ...input, workspacePath: workspace.root };
    }
    const programPath =
      input.runtime === 'workflow'
        ? await this.remote<string>(workspace.id, 'program', { path: input.programPath })
        : undefined;
    const root = await this.remote<string>(workspace.id, 'root');
    return { ...input, workspacePath: root, programPath };
  }

  private workflowVersionFile(workspaceId: string, workDir: string, programRef: string): string {
    const key = createHash('sha256')
      .update(JSON.stringify([workspaceId, workDir, programRef]))
      .digest('hex');
    return path.join(app.getPath('userData'), 'workflow-versions', key + '.json');
  }

  async rememberWorkflowVersion(workDir: string, programRef: string, version: WorkflowVersion): Promise<void> {
    if (!this.current) throw new Error('The active workspace changed.');
    const record = this.workflowVersionFile(this.current.id, workDir, programRef);
    await fs.mkdir(path.dirname(record), { recursive: true, mode: 0o700 });
    await fs.writeFile(record, JSON.stringify(version), { flag: 'wx', mode: 0o600 });
  }

  workflowVersionLookup(): (workDir: string, programRef: string) => Promise<WorkflowVersion | undefined> {
    const workspace = this.current;
    return async (workDir, programRef) => {
      if (!workspace || workspace !== this.current) return undefined;
      return fs
        .readFile(this.workflowVersionFile(workspace.id, workDir, programRef), 'utf8')
        .then(async raw => {
          const version = JSON.parse(raw) as WorkflowVersion;
          if (!version.sourceDirectory && workspace.kind === 'local' && path.isAbsolute(programRef)) {
            const relative = path.relative(workDir, programRef);
            if (
              relative &&
              !path.isAbsolute(relative) &&
              relative !== '..' &&
              !relative.startsWith('..' + path.sep)
            ) {
              const root = await fs.realpath(workspace.root).catch(() => workspace.root);
              version.sourceDirectory = path.dirname(path.join(root, relative));
            }
          }
          if (workspace.kind === 'local' && version.commit && !version.tags) {
            version.tags = await tagsForCommit(workspace.root, version.commit).catch(() => undefined);
          }
          return version;
        })
        .catch(() => undefined);
    };
  }

  workflowTransfer(id: string): RemoteWorkflowTransfer | undefined {
    const workspace = this.assertCurrent(id);
    if (workspace.kind === 'local') return;
    const session = this.ssh;
    if (!session?.connected) throw new Error('SSH workspace is disconnected. Reconnect and retry.');
    return {
      prepare: download => session.request('prepare-bundle', { download, port: workspace.config.controllerPort }),
      release: dir => session.request('release-bundle', { dir }),
    };
  }

  insightTarget(): InsightTarget {
    const workspace = this.current;
    const session = this.ssh;
    if (workspace?.kind === 'ssh' && !session?.connected) {
      throw new Error('SSH workspace is disconnected. Reconnect to open Context Insight.');
    }
    return {
      url: session?.insightUrl ?? localInsightTarget.url,
      ensureReady: async onStarting => {
        if (session) await session.ensureInsight(onStarting);
        else await localInsightTarget.ensureReady(onStarting);
        if (workspace !== this.current || session !== this.ssh) throw new Error('The active workspace changed.');
      },
    };
  }

  lock(): void {
    this.locked = true;
  }
  unlock(): void {
    this.locked = false;
  }

  release(keepRemoteCredentials = false): void {
    this.locked = false;
    this.connectionAttempt += 1;
    this.connecting?.abort(new Error('Workbench is closing.'));
    this.current = undefined;
    if (!keepRemoteCredentials) this.remoteCredentials = undefined;
    hideInsight();
    setRemoteBackend(false, undefined, true);
    const previous = this.ssh;
    this.ssh = undefined;
    previous?.close();
  }

  close(): void {
    this.closed = true;
    this.release();
  }

  register(isWorkbench: (sender: WebContents) => boolean, isStartup: (sender: WebContents) => boolean): void {
    const guard = (event: Electron.IpcMainInvokeEvent): void => {
      if (!isWorkbench(event.sender) || event.senderFrame !== event.sender.mainFrame)
        throw new Error('Invalid workspace caller.');
    };
    const guardStartup = (event: Electron.IpcMainInvokeEvent): void => {
      if (!isStartup(event.sender) || event.senderFrame !== event.sender.mainFrame)
        throw new Error('Invalid startup caller.');
    };
    ipcMain.handle('workspace:ssh-hosts', event => {
      guardStartup(event);
      return listSshHosts();
    });
    ipcMain.handle(
      'workspace:docker-directory',
      (event, input: SshTarget, id: string, path: string, password?: string) => {
        guardStartup(event);
        return this.remoteDirectory(event.sender, input, validateContainerId(id), path, 'browse', password);
      },
    );
    ipcMain.handle('workspace:docker-containers', async (event, input: SshTarget, password?: string) => {
      guardStartup(event);
      const cancel = new AbortController();
      const abort = (): void => cancel.abort();
      event.sender.once('destroyed', abort);
      try {
        const target = validateSshTarget(input);
        const auth =
          password === undefined
            ? undefined
            : await resolveSshPassword(target, password, this.remoteScripts.sshAskpass, cancel.signal);
        return await listDockerContainers(target, cancel.signal, auth);
      } finally {
        event.sender.off('destroyed', abort);
      }
    });
    ipcMain.handle('workspace:ssh-host-save', (event, entry: SshHostEntry) => {
      guardStartup(event);
      return saveSshHost(entry);
    });
    ipcMain.handle('workspace:reconnect', event => {
      guard(event);
      const current = this.current;
      if (current?.kind !== 'ssh' || current.connected) throw new Error('The SSH workspace is not disconnected.');
      return this.connect(current.config);
    });
    ipcMain.handle('workspace:get', event => {
      guard(event);
      return this.workspace;
    });
    ipcMain.handle('workspace:list-versions', async (event, id: string, identifyProject?: boolean) => {
      guard(event);
      const workspace = this.assertCurrent(id);
      if (workspace.kind === 'ssh') return this.remote<WorkspaceVersions | null>(id, 'list-versions');
      const versions = await listWorkspaceVersions(workspace.root);
      if (!versions || !identifyProject) return versions;
      const projectIdentity = await localProjectIdentity(workspace.root);
      this.assertCurrent(id);
      return { ...versions, projectIdentity };
    });
    ipcMain.handle('workspace:init-git', (event, id: string) => {
      guard(event);
      return this.change(async () => {
        const workspace = this.assertCurrent(id);
        if (workspace.kind === 'ssh') {
          await this.remote(id, 'init-git');
          workspace.projectIdentity = await remoteProject(this.ssh!, workspace.config);
        } else await initWorkspaceGit(workspace.root);
      });
    });
    const localRoot = (id: string) => {
      const workspace = this.assertCurrent(id);
      if (workspace.kind !== 'local') throw new Error('Select a local workspace.');
      return workspace.root;
    };
    ipcMain.handle('workspace:commit-files', (event, id: string, sha: string) => {
      guard(event);
      return commitFiles(localRoot(id), sha);
    });
    ipcMain.handle('workspace:commit-diff', (event, id: string, sha: string, file: string) => {
      guard(event);
      return commitDiff(localRoot(id), sha, file);
    });
    ipcMain.handle('workspace:git-preview', async (event, id: string, selection: GitSelection) => {
      guard(event);
      const workspace = this.assertCurrent(id);
      if (workspace.kind !== 'local') throw new Error('Select a local workspace.');
      const result = await previewGitChange(workspace.root, selection);
      this.assertCurrent(id);
      return result;
    });
    ipcMain.handle('workspace:git-change', (event, id: string, change: GitChangeRequest) => {
      guard(event);
      return this.change(async () => {
        const workspace = this.assertCurrent(id);
        if (workspace.kind === 'ssh') {
          if (change.hunk !== undefined || change.discard) throw new Error('Only whole-file staging is supported.');
          await this.remote(id, 'git-change', { path: change.path, staged: change.staged });
        } else await applyGitChange(workspace.root, change);
      });
    });
    ipcMain.handle('workspace:stage-changes', (event, id: string) => {
      guard(event);
      return this.change(async () => {
        const workspace = this.assertCurrent(id);
        if (workspace.kind === 'ssh') await this.remote(id, 'stage-changes');
        else await stageWorkspaceChanges(workspace.root);
      });
    });
    ipcMain.handle(
      'workspace:commit-version',
      (event, id: string, message: string, branch?: string, tag?: string, snapshot?: string) => {
        guard(event);
        return this.change(async () => {
          const workspace = this.assertCurrent(id);
          if (workspace.kind === 'ssh')
            return this.remote<WorkspaceCommitResult>(id, 'commit-version', { message, branch, tag });
          return commitWorkspaceVersion(workspace.root, message, branch, tag, snapshot);
        });
      },
    );
    ipcMain.handle('workspace:list-shared-experiments', async (event, id: string, remote: string) => {
      guard(event);
      const workspace = this.assertCurrent(id);
      const root = workspace.kind === 'ssh' ? this.remoteEvidence().git : workspace.root;
      const notesOwner =
        workspace.kind === 'ssh' ? workspace.projectIdentity : await localProjectIdentity(workspace.root);
      const result = await listSharedExperiments(root, remote);
      this.assertCurrent(id);
      return { ...result, records: result.records.map(record => ({ ...record, notesOwner })) };
    });
    ipcMain.handle(
      'workspace:read-shared-experiment-file',
      (event, id: string, remote: string, experiment: string, tip: string, file: string) => {
        guard(event);
        const workspace = this.assertCurrent(id);
        return readSharedExperimentFile(
          workspace.kind === 'ssh' ? this.remoteEvidence().git : workspace.root,
          remote,
          experiment,
          tip,
          file,
        );
      },
    );
    ipcMain.handle('workspace:fetch-versions', (event, id: string, remote: string) => {
      guard(event);
      return this.change(async () => {
        const workspace = this.assertCurrent(id);
        await fetchProjectGitRemote(workspace.kind === 'ssh' ? this.remoteEvidence().git : workspace.root, remote);
      });
    });
    ipcMain.handle('workspace:pull-branch', (event, id: string, remote: string, branch: string, head: string) => {
      guard(event);
      return this.change(async () => {
        const workspace = this.assertCurrent(id);
        if (workspace.kind !== 'local') throw new Error('Select a local workspace.');
        await pullWorkspaceBranch(workspace.root, remote, branch, head);
      });
    });
    ipcMain.handle(
      'workspace:push-version',
      (event, id: string, remote: string, kind: string, name: string, expected?: string) => {
        guard(event);
        return this.change(async () => {
          const workspace = this.assertCurrent(id);
          if (workspace.kind !== 'local') throw new Error('Git remote sync requires a local project clone.');
          await pushProjectGitRef(workspace.root, remote, kind, name, expected);
        });
      },
    );
    ipcMain.handle(
      'workspace:checkout-version',
      (event, id: string, kind: string, name: string, remote?: string, expectedCommit?: string) => {
        guard(event);
        return this.change(async () => {
          const workspace = this.assertCurrent(id);
          let experimentCommit: string | undefined;
          if ((kind === 'remote-commit' || kind === 'new-branch') && workspace.kind !== 'local') {
            throw new Error('Git remote sync requires a local project clone.');
          }
          if (kind === 'local-experiment') {
            if (!/^[a-f0-9]{40,64}$/.test(name)) throw new Error('Select a local experiment snapshot.');
            experimentCommit = name;
          }
          if (kind === 'shared-experiment') {
            if (!remote || !expectedCommit) {
              throw new Error('Select a fetched shared experiment.');
            }
            const experiment = await getFetchedSharedExperiment(
              workspace.kind === 'ssh' ? this.remoteEvidence().git : workspace.root,
              remote,
              name,
              expectedCommit,
            );
            experimentCommit = experiment.report.snapshotCommit;
          }
          const root =
            workspace.kind === 'ssh'
              ? await this.remote<string>(
                  id,
                  'checkout-version',
                  experimentCommit ? { kind: 'local-experiment', name: experimentCommit } : { kind, name },
                )
              : await checkoutWorkspaceVersion(
                  workspace.root,
                  experimentCommit ? 'commit' : kind,
                  experimentCommit ?? name,
                  path.join(app.getPath('userData'), 'workflow-worktrees'),
                  remote,
                  experimentCommit ?? expectedCommit,
                  Boolean(experimentCommit),
                );
          this.assertCurrent(id);
          if (root === workspace.root) return this.current;
          if (workspace.kind === 'ssh') {
            const config = { ...workspace.config, root };
            const projectIdentity = await remoteProject(this.ssh!, config);
            this.current = { ...workspace, id: remoteWorkspaceId(config), root, config, projectIdentity };
          } else {
            this.current = localWorkspace(root);
          }
          return this.current;
        });
      },
    );
    ipcMain.handle('workspace:list-tree', (event, id: string, directory?: string) => {
      guard(event);
      return this.list(id, directory);
    });
    ipcMain.handle('workspace:list-workflows', async (event, id: string) => {
      guard(event);
      const workspace = this.assertCurrent(id);
      const files =
        workspace.kind === 'ssh'
          ? await identifyWorkflows(
              await this.remote<string[]>(id, 'list-workflows'),
              async file => (await this.read(id, file)).content,
            )
          : await listWorkflowFiles(workspace.root);
      this.assertCurrent(id);
      return files;
    });
    ipcMain.handle('workspace:create-workflow', (event, id: string, file: string, content: string) => {
      guard(event);
      return this.change(async () => {
        const workspace = this.assertCurrent(id);
        if (workspace.kind === 'local') return createWorkflowFile(workspace.root, file, content);
        checkWorkflowContent(content);
        return this.remote<WorkspaceFile>(id, 'create-workflow', { path: file, content });
      });
    });
    ipcMain.handle(
      'workspace:show-entry-menu',
      (event, id: string, file: string, position: { x: number; y: number }, labels: WorkspaceEntryMenuLabels) => {
        guard(event);
        const workspace = this.assertCurrent(id);
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) return null;
        if (file && file.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\0'))) {
          throw new Error('Invalid workspace file path.');
        }
        const absolutePath = !file
          ? workspace.root
          : workspace.kind === 'local'
            ? this.localPath(workspace.root, file)
            : path.posix.join(workspace.root, file);
        return new Promise<WorkspaceEntryAction | null>(resolve => {
          const createItems = [
            { label: labels.newFile, click: () => resolve('newFile') },
            { label: labels.newFolder, click: () => resolve('newFolder') },
          ];
          const menu = Menu.buildFromTemplate(
            !file
              ? createItems
              : [
                  ...createItems,
                  { type: 'separator' },
                  ...(labels.open
                    ? [{ label: labels.open, click: () => resolve('open') }, { type: 'separator' as const }]
                    : []),
                  { label: labels.copyPath, click: () => clipboard.writeText(absolutePath) },
                  { label: labels.copyRelativePath, click: () => clipboard.writeText(file) },
                  { type: 'separator' },
                  { label: labels.rename, click: () => resolve('rename') },
                  { label: labels.delete, click: () => resolve('delete') },
                ],
          );
          menu.popup({ window, x: position.x, y: position.y, callback: () => resolve(null) });
        });
      },
    );
    ipcMain.handle(
      'workspace:mutate-entry',
      (event, id: string, entry: WorkspaceEntry, mutation: WorkspaceEntryMutation) => {
        guard(event);
        return this.mutateEntry(id, entry, mutation);
      },
    );
    ipcMain.handle('workspace:read-file', (event, id: string, file: string) => {
      guard(event);
      return this.read(id, file);
    });
    ipcMain.handle('workspace:write-file', (event, id: string, file: string, content: string, version?: string) => {
      guard(event);
      return this.write(id, file, content, version);
    });
  }
}
