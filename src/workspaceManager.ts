import { BrowserWindow, clipboard, dialog, ipcMain, Menu, type WebContents } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { stopAllExecutionPolls } from './executionBackend/events';
import { setRemoteBackend } from './executionBackend/http';
import type { CreateRunInput } from './shared/protocol';
import {
  DEFAULT_REMOTE_INSIGHT_PORT,
  type RemoteWorkspaceConfig,
  type SshHostEntry,
  type Workspace,
  type WorkspaceFile,
  type WorkspaceEntry,
  type WorkspaceEntryAction,
  type WorkspaceFileChange,
  type WorkspaceEntryMenuLabels,
  type WorkspaceEntryMutation,
} from './shared/workspace';
import { hideInsight, localInsightTarget, type InsightTarget } from './observability/insightView';
import { listSshHosts, saveSshHost } from './remoteWorkspace/sshConfig';
import { listDockerContainers } from './remoteWorkspace/dockerWorkspace';
import { resolveSshPassword, validateSshPassword } from './remoteWorkspace/sshPassword';
import { validateSshTarget, type SshTarget } from './remoteWorkspace/sshTransport';
import { SshWorkspace, validateRemoteConfig, type RemoteWorkspaceScripts } from './remoteWorkspace/sshWorkspace';
import { listWorkspaceDirectory, mutateLocalWorkspaceEntry, type WorkspaceNode } from './workspaceFiles';

function localWorkspace(root: string): Workspace {
  return { kind: 'local', id: 'local:' + root, root };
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

  choose(): Promise<Workspace | undefined> {
    return this.change(async () => {
      if (this.locked) throw new Error('The workspace is fixed for this window.');
      const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
      const root = result.canceled ? undefined : result.filePaths[0];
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

  prepareRemote(input: RemoteWorkspaceConfig, password?: string): RemoteWorkspaceConfig {
    const config = validateRemoteConfig(input);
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
      const id =
        'ssh:' +
        JSON.stringify([
          config.host,
          config.root,
          config.controllerPort,
          config.insightPort ?? DEFAULT_REMOTE_INSIGHT_PORT,
          config.sshPort,
          ...(config.container ? [config.container.id] : []),
        ]);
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
          if (this.ssh !== disconnected) return;
          this.ssh = undefined;
          this.current = { kind: 'ssh', id, root: config.root, config, connected: false };
          setRemoteBackend(true);
          hideInsight();
          this.notifyDisconnect(id);
        },
        onStarting,
        connecting.signal,
        password,
      ).finally(() => {
        this.connecting = undefined;
      });
      if (this.closed || attempt !== this.connectionAttempt) {
        session.close();
        throw new Error('Workbench is closing.');
      }
      const switched = this.current?.id !== id;
      const previous = this.ssh;
      this.ssh = session;
      session.onFilesChanged = change => {
        if (this.ssh === session) this.notifyFilesChanged(id, change);
      };
      this.current = { kind: 'ssh', id, root: config.root, config, connected: true };
      if (switched) stopAllExecutionPolls();
      hideInsight();
      setRemoteBackend(true, session.url, switched);
      previous?.close();
      return this.current;
    });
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

  async read(id: string, file: string): Promise<WorkspaceFile> {
    const workspace = this.assertCurrent(id);
    if (workspace.kind === 'ssh') return this.remote(id, 'read', { path: file });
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
    const workspace = input.workspaceId ? this.assertCurrent(input.workspaceId) : this.current;
    if (workspace?.kind !== 'ssh') return input;
    if (!input.workspaceId) throw new Error('A remote workspace ID is required.');
    const programPath =
      input.runtime === 'workflow'
        ? await this.remote<string>(workspace.id, 'program', { path: input.programPath })
        : undefined;
    const root = await this.remote<string>(workspace.id, 'root');
    return { ...input, workspacePath: root, programPath };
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

  release(): void {
    this.locked = false;
    this.connectionAttempt += 1;
    this.connecting?.abort(new Error('Workbench is closing.'));
    this.current = undefined;
    this.remoteCredentials = undefined;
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
    ipcMain.handle('workspace:list-tree', (event, id: string, directory?: string) => {
      guard(event);
      return this.list(id, directory);
    });
    ipcMain.handle(
      'workspace:show-entry-menu',
      (event, id: string, file: string, position: { x: number; y: number }, labels: WorkspaceEntryMenuLabels) => {
        guard(event);
        const workspace = this.assertCurrent(id);
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) return null;
        if (file.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\0'))) {
          throw new Error('Invalid workspace file path.');
        }
        const absolutePath =
          workspace.kind === 'local' ? this.localPath(workspace.root, file) : path.posix.join(workspace.root, file);
        return new Promise<WorkspaceEntryAction | null>(resolve => {
          const menu = Menu.buildFromTemplate([
            ...(labels.open
              ? [{ label: labels.open, click: () => resolve('open') }, { type: 'separator' as const }]
              : []),
            { label: labels.copyPath, click: () => clipboard.writeText(absolutePath) },
            { label: labels.copyRelativePath, click: () => clipboard.writeText(file) },
            { type: 'separator' },
            { label: labels.rename, click: () => resolve('rename') },
            { label: labels.delete, click: () => resolve('delete') },
          ]);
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
