import { configureBundledServices } from './bundledServices';
import { stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { registerAgent } from './main/ideAgentIpc';
import { registerCollaboration } from './main/collaborationIpc';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, type WebContents } from 'electron';
import path from 'node:path';
import sshAskpass from '../remote/ssh-askpass.sh?raw';
import dockerDirectory from '../remote/docker-directory.py?raw';
import dockerRelay from '../remote/docker-relay.py?raw';
import experiments from '../remote/experiments.py?raw';
import workspaceHelper from '../remote/axcor-workspace-helper?raw';
import helperBootstrap from '../remote/workspace-helper-bootstrap.py?raw';
import started from 'electron-squirrel-startup';
import { stopAllExecutionPolls } from './executionBackend/events';
import { registerExecutionBackendIpc } from './executionBackend/ipc';
import {
  attachInsightViewTo,
  hideInsight,
  showInsight,
  updateInsightBounds,
  type InsightBounds,
} from './observability/insightView';
import { stopInsightIfStarted } from './observability/insightService';
import { WorkspaceManager } from './workspaceManager';
import { stopExecutionBackendIfStarted } from './executionBackend/lifecycle';
import { recentWorkspaces, rememberWorkspace } from './recentWorkspaces';
import { registerStartupIpc } from './startup';
import type { RemoteWorkspaceConfig } from './shared/workspace';

if (started) app.quit();

declare const AXCOR_E2E_BUILD: boolean;
declare const AXCOR_COLLABORATION_DESKTOP: boolean;
const demoRoot =
  typeof AXCOR_COLLABORATION_DESKTOP !== 'undefined' && AXCOR_COLLABORATION_DESKTOP
    ? process.env.COLLABORATOR_PROJECT_ROOT
    : undefined;
const silent = typeof AXCOR_E2E_BUILD !== 'undefined' && AXCOR_E2E_BUILD && process.argv.includes('--axcor-silent');
if (silent && process.platform === 'darwin') app.setActivationPolicy('accessory');

const userData = process.env.AXCOR_STUDIO_USER_DATA;
if (userData) {
  app.setPath('userData', userData);
  app.setPath('sessionData', userData);
}

const bundledArchive = process.platform === 'win32' ? 'services.zip' : 'services.tar.gz';
if (
  app.isPackaged &&
  ((process.platform === 'darwin' && process.arch === 'arm64') ||
    (process.platform === 'win32' && process.arch === 'x64')) &&
  statSync(path.join(process.resourcesPath, bundledArchive), { throwIfNoEntry: false })
) {
  configureBundledServices(process.resourcesPath, app.getPath('userData'));
}

let splashWindow: BrowserWindow | undefined;
let remoteWorkspaceWindow: BrowserWindow | undefined;
let selectedRemoteWorkspace: RemoteWorkspaceConfig | undefined;
let workbenchWindow: BrowserWindow | undefined;
let quitting = false;
const workspaces = new WorkspaceManager(
  {
    helper: workspaceHelper.replace('# EXPERIMENTS', () => experiments),
    helperBootstrap,
    dockerDirectory,
    dockerRelay,
    sshAskpass,
  },
  id => {
    if (workbenchWindow && !workbenchWindow.isDestroyed()) {
      workbenchWindow.webContents.send('workspace:disconnected', id);
    }
  },
  (id, change) => {
    if (workbenchWindow && !workbenchWindow.isDestroyed()) {
      workbenchWindow.webContents.send('workspace:files-changed', id, change);
    }
  },
);
const SPLASH_WIDTH = 640;
// The chooser shows a single hint when empty, or up to three 42px rows before scrolling.
const SPLASH_BASE_HEIGHT = 402;
const RECENT_ROW_HEIGHT = 42;
const RECENT_HINT_HEIGHT = 34;
const webPreferences = {
  backgroundThrottling: !silent,
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
};

function loadRenderer(window: BrowserWindow, page?: 'startup' | 'remote'): Promise<void> {
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    const url = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    if (page) url.searchParams.set(page, '1');
    return window.loadURL(url.href);
  }
  const entry = path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`);
  return window.loadFile(entry, page ? { query: { [page]: '1' } } : undefined);
}

function createSplash(selection?: string | RemoteWorkspaceConfig): void {
  nativeTheme.themeSource = 'dark';
  const rows = Math.min(recentWorkspaces().length, 3);
  const height = SPLASH_BASE_HEIGHT + (rows ? rows * RECENT_ROW_HEIGHT : RECENT_HINT_HEIGHT);
  const window = new BrowserWindow({
    title: 'Axcor Studio',
    width: SPLASH_WIDTH,
    height: Math.min(height, screen.getPrimaryDisplay().workArea.height),
    frame: false,
    resizable: false,
    show: false,
    backgroundColor: '#141726',
    webPreferences,
  });
  splashWindow = window;
  window.webContents.ipc.handle('startup:initial-workspace', async event => {
    if (event.senderFrame !== window.webContents.mainFrame || workbenchWindow || quitting) return;
    const root = selection;
    selection = undefined;
    if (typeof root !== 'string') return root;
    if (!(await workspaces.choose(root))) throw new Error('无法访问目录 / Folder unavailable: ' + root);
    // Only the collaboration image opens its mounted example without execution or Insight services.
    if (demoRoot && root === demoRoot) {
      createWorkbench(event.sender);
      return;
    }
    return root;
  });
  const failStartup = (error: unknown) => {
    if (quitting || window.isDestroyed() || window.isVisible()) return;
    clearTimeout(timeout);
    if (silent) console.error(error);
    else dialog.showErrorBox('Axcor Studio 启动失败', String(error));
    app.quit();
  };
  const timeout = setTimeout(() => failStartup('启动页加载超时，请重新启动应用。'), 30_000);
  window.webContents.ipc.once('startup:splash-loaded', event => {
    if (quitting || event.senderFrame !== window.webContents.mainFrame) return;
    clearTimeout(timeout);
    if (!silent) window.show();
  });
  window.on('closed', () => {
    clearTimeout(timeout);
    if (splashWindow !== window) return;
    splashWindow = undefined;
    if (!quitting) app.quit();
  });
  void loadRenderer(window, 'startup').catch(failStartup);
}

function chooseRemoteWorkspace(parent: BrowserWindow, english: boolean): Promise<RemoteWorkspaceConfig | undefined> {
  const { workArea } = screen.getDisplayMatching(parent.getBounds());
  const window = new BrowserWindow({
    parent,
    title: english ? 'Open remote workspace' : '打开远程工作区',
    width: Math.min(440, workArea.width),
    height: Math.min(480, workArea.height),
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#121522',
    webPreferences,
  });
  remoteWorkspaceWindow = window;
  window.center();
  if (!silent) window.once('ready-to-show', () => window.show());
  return new Promise((resolve, reject) => {
    window.once('closed', () => {
      remoteWorkspaceWindow = undefined;
      const config = selectedRemoteWorkspace;
      selectedRemoteWorkspace = undefined;
      resolve(config);
    });
    void loadRenderer(window, 'remote').catch(error => {
      if (window.isDestroyed()) return;
      reject(error);
      window.destroy();
    });
  });
}

function showWorkbenchFailure(window: BrowserWindow, message: string): void {
  if (window !== workbenchWindow || quitting) return;
  nativeTheme.themeSource = 'dark';
  splashWindow?.webContents.send('startup:workbench-failed', message);
  workspaces.unlock();
  window.destroy();
}

// Keep the actual source even if the profile cannot persist recent workspaces.
let lastLocalRoot: string | undefined;

function createWorkbench(sender: WebContents): void {
  if (quitting || sender !== splashWindow?.webContents || workbenchWindow) return;
  const window = new BrowserWindow({
    backgroundColor: '#0b0d18',
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    webPreferences,
  });
  workbenchWindow = window;
  workspaces.lock();
  let switching = false;
  const initial = workspaces.workspace;
  const source = lastLocalRoot;
  const previous = recentWorkspaces().find(entry => entry.kind === 'local' && entry.root !== initial?.root);
  const previousLocal = () => {
    const current = workspaces.workspace;
    if (current?.kind !== 'local' || initial?.kind !== 'local') return;
    // Opening a snapshot changes the worktree inside the existing window, bypassing startup history.
    if (current.root !== initial.root) return initial.root;
    if (source && source !== initial.root) return source;
    return previous?.kind === 'local' ? previous.root : undefined;
  };
  window.webContents.ipc.handle('startup:previous-local', event => {
    if (event.senderFrame === window.webContents.mainFrame) return previousLocal();
  });
  window.webContents.ipc.handle('startup:browse-remote', (event, path: string) => {
    if (event.senderFrame !== window.webContents.mainFrame || quitting || switching || window !== workbenchWindow)
      throw new Error('Invalid workspace caller.');
    return workspaces.currentRemoteDirectory(event.sender, path, 'list');
  });
  window.webContents.ipc.handle('startup:switch', async (event, destination: unknown, remoteRoot?: string) => {
    if (event.senderFrame !== window.webContents.mainFrame || quitting || switching || splashWindow) return;
    switching = true;
    try {
      let root: string | undefined;
      let remote: RemoteWorkspaceConfig | undefined;
      if (destination === 'remote') {
        const current = workspaces.workspace;
        if (current?.kind !== 'ssh' || !remoteRoot || remoteRoot === '/' || remoteRoot === current.root) return;
        await workspaces.currentRemoteDirectory(event.sender, remoteRoot, 'check');
        if (quitting || window !== workbenchWindow) return;
        remote = { ...current.config, root: remoteRoot };
      } else if (destination === 'previous') {
        root = previousLocal();
        if (!root) return;
        if (!(await stat(root)).isDirectory()) throw new Error('Folder unavailable: ' + root);
        if (quitting || window !== workbenchWindow) return;
      } else if (destination === 'local' && workspaces.workspace?.kind === 'local') {
        const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
        root = result.filePaths[0];
        if (quitting || window !== workbenchWindow || result.canceled || !root) return;
        if (workspaces.workspace?.kind === 'local' && workspaces.workspace.root === root) return;
      } else if (destination !== 'startup') return;
      // Keep a window alive so window-all-closed doesn't quit the app during the handoff.
      createSplash(remote ?? root);
      if (workspaces.workspace?.kind === 'local') lastLocalRoot = workspaces.workspace.root;
      window.destroy();
      stopAllExecutionPolls();
      workspaces.release(Boolean(remote));
    } finally {
      switching = false;
    }
  });
  window.on('closed', () => {
    workbenchWindow = undefined;
  });
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[renderer] failed to load ${validatedURL}: ${errorCode} ${errorDescription}`);
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[renderer] process exited: ${details.reason}`);
    if (splashWindow) showWorkbenchFailure(window, details.reason);
  });
  void loadRenderer(window).catch(error => showWorkbenchFailure(window, String(error)));
}

app.whenReady().then(() => {
  ipcMain.on('appearance:color-scheme', (event, scheme: unknown) => {
    if (event.sender !== workbenchWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    if (scheme === 'light' || scheme === 'dark') nativeTheme.themeSource = scheme;
  });
  const isStartup = (sender: WebContents): boolean =>
    sender === splashWindow?.webContents && !workbenchWindow && !quitting;
  const isRemoteChooser = (sender: WebContents): boolean =>
    sender === remoteWorkspaceWindow?.webContents && !quitting;
  ipcMain.on('startup:close', event => {
    const window = splashWindow;
    if (!window || quitting || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
      return;
    window.close();
  });
  ipcMain.handle('startup:choose-remote', (event, english: boolean) => {
    if (
      !splashWindow ||
      !isStartup(event.sender) ||
      event.senderFrame !== event.sender.mainFrame ||
      remoteWorkspaceWindow
    ) {
      throw new Error('Invalid remote workspace request.');
    }
    return chooseRemoteWorkspace(splashWindow, english);
  });
  ipcMain.handle('startup:remote-submit', async (event, config: RemoteWorkspaceConfig, password?: string) => {
    if (!remoteWorkspaceWindow || !isRemoteChooser(event.sender) || event.senderFrame !== event.sender.mainFrame)
      throw new Error('Invalid remote workspace request.');
    const prepared = await workspaces.prepareRemote(event.sender, config, password);
    if (!remoteWorkspaceWindow || event.sender.isDestroyed() || !isRemoteChooser(event.sender)) return;
    selectedRemoteWorkspace = prepared;
    remoteWorkspaceWindow.close();
  });
  ipcMain.on('startup:remote-resize', (event, height: number) => {
    const window = remoteWorkspaceWindow;
    if (
      !window ||
      !isRemoteChooser(event.sender) ||
      event.senderFrame !== event.sender.mainFrame ||
      !Number.isFinite(height) ||
      height <= 0
    )
      return;
    const bounds = window.getBounds();
    const [width, contentHeight] = window.getContentSize();
    const { workArea } = screen.getDisplayMatching(bounds);
    const frameHeight = bounds.height - contentHeight;
    const nextHeight = Math.max(1, Math.min(Math.ceil(height), workArea.height - frameHeight));
    if (nextHeight === contentHeight) return;
    window.setContentSize(width, nextHeight);
    const maxY = workArea.y + workArea.height - nextHeight - frameHeight;
    if (bounds.y > maxY) window.setPosition(bounds.x, maxY);
  });
  registerStartupIpc(workspaces, isStartup, (sender, state) => {
    if (quitting || !splashWindow || sender !== splashWindow.webContents) return;
    if (state.execution.phase === 'ready' && state.insight.phase === 'ready') {
      createWorkbench(sender);
      return;
    }
  });
  ipcMain.on('startup:workbench-loaded', ({ sender }, error?: string) => {
    const window = workbenchWindow;
    const splash = splashWindow;
    if (quitting || !window || sender !== window.webContents || !splash) return;
    if (error) {
      showWorkbenchFailure(window, error);
      return;
    }
    attachInsightViewTo(window);
    if (!silent) window.show();
    if (workspaces.workspace) rememberWorkspace(workspaces.workspace);
    // Native visibility can lag behind show(). Mark the handoff before firing the splash's closed event.
    splashWindow = undefined;
    splash.destroy();
  });
  workspaces.register(sender => sender === workbenchWindow?.webContents, isRemoteChooser);
  const { evidence, scoreOptimization } = registerExecutionBackendIpc(
    sender => sender === workbenchWindow?.webContents,
    input => workspaces.prepareRun(input),
    () => workspaces.insightTarget(),
    () => (workspaces.workspace?.kind === 'local' ? workspaces.workspace.root : undefined),
    () => workspaces.workflowVersionLookup(),
    (workDir, programRef, version) => workspaces.rememberWorkflowVersion(workDir, programRef, version),
    () => workspaces.remoteEvidence(),
    id => workspaces.workflowTransfer(id),
  );
  registerAgent(
    () => workbenchWindow?.webContents,
    () => workspaces.workspace,
    evidence,
    workspaces,
    scoreOptimization,
  );
  registerCollaboration(
    () => workbenchWindow?.webContents,
    () => workspaces.workspace,
  );
  ipcMain.handle('insight:show', (_event, path: string, bounds: InsightBounds, isDark: boolean) => {
    return showInsight(path, bounds, isDark, workspaces.insightTarget());
  });
  ipcMain.handle('insight:update-bounds', (_event, bounds: InsightBounds) => {
    updateInsightBounds(bounds);
  });
  ipcMain.handle('insight:hide', () => {
    hideInsight();
  });
  createSplash(demoRoot);
  app.on('activate', () => {
    if (!quitting && !splashWindow && !workbenchWindow) createSplash();
  });
});

process.on('SIGTERM', () => app.quit());
process.on('SIGINT', () => app.quit());

let servicesStopped = false;
app.on('before-quit', event => {
  if (servicesStopped) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  workspaces.close();
  stopAllExecutionPolls();
  void Promise.allSettled([stopExecutionBackendIfStarted(true), stopInsightIfStarted()]).then(results => {
    for (const result of results) if (result.status === 'rejected') console.error(result.reason);
    servicesStopped = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  stopAllExecutionPolls();
  workspaces.release();
  if (process.platform !== 'darwin') app.quit();
});
