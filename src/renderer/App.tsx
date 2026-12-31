import {
  CaretDown,
  ChartLine,
  FileText,
  Moon,
  PlayCircle,
  SlidersHorizontal,
  Sparkle,
  Sun,
  X,
} from '@phosphor-icons/react';
import './studio.css';
import { flushSync } from 'react-dom';
import { readSessionDefaults, sessionConfigFile, sessionDefaults, type SessionForm } from './sessionDefaults';
import { RemoteFolderDialog } from './components/RemoteFolderDialog';
import { WorkspaceStart } from './components/WorkspaceStart';
import { RunHistory, type RunReadState } from './components/RunHistory';
import { MagicBar } from './components/MagicBar';
import { AgentSidebar, useAgentChat } from './components/AgentSidebar';
import { useCollaborationInbox } from './components/CollaborationInbox';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WorkbenchExecutionClient } from './services/executionClient';
import type { SessionModelOption } from '../shared/executionBackendIpc';
import {
  GRAPH_WORKFLOW_FORMAT,
  type GraphRunParams,
  type InputSnapshot,
  type Run,
  type RunEvent,
  type RuntimeId,
} from '../shared/protocol';
import { isTerminalRun, runEventKey } from '../shared/run';
import { EVIDENCE_DIRTY_WORKSPACE } from '../shared/runEvidence';
import type { LocalExperiment } from '../shared/runEvidence';
import './experiment-detail.css';
import { experimentNotes } from './components/ExperimentNotes';
import { recipeFor, rememberRun, submittedSessionPrompt, type Origin } from './workbench/replay';
import { ExperimentComparison, type ComparisonActions } from './components/ExperimentComparison';
import { ExperimentCatalog, LocalExperimentDetails, type CatalogEntry } from './components/ExperimentCatalog';
import type { SharedExperiment } from '../shared/sharedExperiment';
import type { WorkspaceNode } from '../workspaceFiles';
import {
  remoteWorkspaceLabel,
  type Workspace,
  type WorkspaceFileChange,
  type WorkspaceVersionKind,
  type WorkspaceEntry,
  type WorkspaceEntryMutation,
} from '../shared/workspace';
import { remoteWorkspaceCopy } from './components/RemoteWorkspaceForm';
import './remote-workspace.css';
import { NavigationRail } from './components/NavigationRail';
import { SidebarAction, SidebarFrame } from './components/SidebarFrame';
import {
  navigationSchema,
  type NavigationEntry,
  type NavigationId,
  type SidebarId,
  type SidebarViews,
} from './workbench/navigation';
import { SharedExperimentDetails, experimentTabTitle, scorePath } from './components/SharedExperimentPanel';
import {
  WorkspaceVersionsPanel,
  type VersionSection,
  type VersionSummary,
} from './components/WorkspaceVersionsPanel';
import { GitCommitChanges } from './components/GitCommitChanges';
import { WorkspaceExplorer } from './components/WorkspaceExplorer';
import { EditorPanes, type ApplyDraft } from './components/MonacoEditor';
import { editorLanguage } from './components/editorLanguage';
import { WorkspaceFileDialog } from './components/WorkspaceFileDialog';
import { sessionName } from './components/SessionHandoff';
import { RunDetail } from './components/RunDetail';
import { RunConfiguration, supportsCpx, type GraphVariableRow } from './components/RunsPanel';
import {
  errorMessage,
  useWorkbenchErrors,
  WorkbenchErrorContext,
  WorkbenchErrorDialog,
} from './components/WorkbenchErrorDialog';
import { ResizeHandle } from './components/ResizeHandle';
import { createEditorGroupLayout, splitEditorGroup } from './workbench/layout';
import type { EditorGroupOrientation } from './workbench/layout';
import { createWorkbenchLayout, toggleWorkbenchPart } from './workbench/layoutService';
import { loadWorkbenchState, saveWorkbenchState } from './workbench/storage';
import { createWorkbenchServices, WorkbenchCommandService } from './workbench/services';
import { SettingsModal } from './components/SettingsModal';
import type { ThemeId } from './components/SettingsModal';
import {
  defaultFont,
  defaultTheme,
  defaultTypography,
  normalizeTypography,
  resolveFont,
  migrateLegacyThemeId,
  themes,
} from './settings';
import { messages, type LocaleId } from './i18n';

const client = new WorkbenchExecutionClient();
const parentDirectory = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
type ContentTab =
  | { kind: 'file' | 'run' | 'insight'; resource: string }
  | { kind: 'catalog'; resource: string }
  | { kind: 'config'; resource: string; returnTo?: string }
  | { kind: 'compare'; resource: string; entries: CatalogEntry[]; returnTo?: string }
  | {
      kind: 'localExperiment';
      artifacts?: boolean;
      workspaceId: string;
      resource: string;
      record: LocalExperiment;
      returnTo?: string;
    }
  | { kind: 'version'; resource: string; version: VersionSummary; returnTo?: string }
  | {
      kind: 'experiment';
      resource: string;
      workspaceId: string;
      remote: string;
      record: SharedExperiment;
      returnTo?: string;
    };

const catalogTab: ContentTab = { kind: 'catalog', resource: '' };
const insightTab: ContentTab = { kind: 'insight', resource: '' };
const tabKey = ({ kind, resource }: ContentTab): string => kind + ':' + resource;
const entryIncludes = (entry: WorkspaceEntry, name: string): boolean =>
  name === entry.path || (entry.type === 'dir' && name.startsWith(entry.path + '/'));
const fileName = (path: string): string => path.split('/').at(-1) ?? path;

const collaborationDesktop = import.meta.env?.MODE === 'collaboration-desktop';

export default function App(): JSX.Element {
  const [workspace, setWorkspace] = useState<Workspace>();
  const currentWorkspace = useRef<Workspace>();
  const generation = useRef(0);
  const changingWorkspace = useRef(false);
  const [reconnecting, setReconnecting] = useState(false);
  const reconnectAction = useRef<() => void>(() => {});
  const [checkingOut, setCheckingOut] = useState(false);
  const versions = useRef<Record<string, string | undefined>>(Object.create(null));
  const savingFiles = useRef(new Set<string>());
  const fileRequests = useRef(new Map<string, symbol>());
  const queueFileSync = useRef<(id: string, change: WorkspaceFileChange) => void>();
  const syncRemoteFiles = useRef<(id: string, change: WorkspaceFileChange) => Promise<void>>();
  const selection = useRef<symbol>();
  const { error: workbenchError, reportError, dismissError } = useWorkbenchErrors();
  const errorDialogOpen = Boolean(workbenchError);
  const [replay, setReplay] = useState<{ origin: Origin; missing: boolean; commit?: string }>();
  const [pendingFileAction, setPendingFileAction] = useState<{
    kind: WorkspaceEntryMutation['kind'];
    entry: WorkspaceEntry;
  }>();
  const dismissFileAction = (): void => {
    setPendingFileAction(current => (current === pendingFileAction ? undefined : current));
  };
  const [startingRun, setStartingRun] = useState(false);
  const [exclusiveRun, setExclusiveRun] = useState(true);
  const [experimentsFullWidth, setExperimentsFullWidth] = useState(false);
  const runInFlight = useRef(false);
  const [reviewRuns, setReviewRuns] = useState(false);
  const saveChangesDialog = useRef<HTMLDialogElement>(null);
  const [tree, setTree] = useState<WorkspaceNode[]>([]);
  const workspaceDirectories = useRef(new Map<string, WorkspaceNode[]>());
  useEffect(() => {
    if (
      pendingFileAction &&
      pendingFileAction.kind !== 'delete' &&
      pendingFileAction.entry.path &&
      !tree.some(node => node.path === pendingFileAction.entry.path)
    ) {
      setPendingFileAction(current => (current === pendingFileAction ? undefined : current));
    }
  }, [pendingFileAction, tree]);
  const [file, setFile] = useState('');
  const [contents, setContents] = useState<Record<string, string>>({});
  const [savedContents, setSavedContents] = useState<Record<string, string>>({});
  const changedFiles = useRef(new Map<string, symbol>());
  const [pendingClosePath, setPendingClosePath] = useState<string>();
  const [savingBeforeClose, setSavingBeforeClose] = useState(false);
  const isFileDirty = (path: string): boolean =>
    savedContents[path] !== undefined && contents[path] !== savedContents[path];
  const [runs, setRuns] = useState<Run[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [eventsByRun, setEventsByRun] = useState<Record<string, RunEvent[]>>({});
  const [activeNavigation, setActiveNavigation] = useState<SidebarId>('runs');
  const [runRead, setRunRead] = useState<RunReadState>(collaborationDesktop ? 'disabled' : 'loading');
  const runReadId = useRef(0);
  type Landing = 'home' | 'library' | 'history';
  const [landing, setLanding] = useState<Landing>('home');
  const runOrigins = useRef(new Map<string, Landing>());
  const [homeStyle, setHomeStyle] = useState(() => loadWorkbenchState('workbench.homeStyle', 'linear'));
  useEffect(() => saveWorkbenchState('workbench.homeStyle', homeStyle), [homeStyle]);
  const [insightFromRail, setInsightFromRail] = useState(false);
  const [contentTabs, setContentTabs] = useState<ContentTab[]>([]);
  const [activeTabKey, setActiveTabKey] = useState<string>();
  const lastRegularTabKey = useRef<string>();
  const activeTab = contentTabs.find(tab => tabKey(tab) === activeTabKey);
  const currentPage = activeTab ? undefined : landing;
  const configuring = activeTab?.kind === 'config';
  const activateTab = (tab: ContentTab): void => {
    const key = tabKey(tab);
    setActiveTabKey(key);

    if (tab.kind !== 'insight') {
      lastRegularTabKey.current = key;
      setInsightFromRail(false);
    }
    if (tab.kind === 'insight') setInsightFailed(false);
    if (tab.kind === 'catalog') setExperimentsFullWidth(true);
    else if (!['experiment', 'localExperiment', 'compare'].includes(tab.kind)) setExperimentsFullWidth(false);
    if (tab.kind === 'file') setFile(tab.resource);
    if (tab.kind === 'run') setSelectedRunId(tab.resource);
    if (tab.kind === 'config' || (tab.kind === 'run' && gitPage)) setActiveNavigation('runs');
  };
  const [scoreRevision, setScoreRevision] = useState(0);
  const refreshSnapshots = async () => {
    setScoreRevision(r => r + 1);
    if (!contentTabs.some(tab => tab.kind === 'localExperiment')) return;
    const scope = generation.current;
    const records = await window.executionBackend.listLocalExperiments(workspace?.kind === 'ssh');
    if (scope !== generation.current || changingWorkspace.current) return;
    setContentTabs(previous =>
      previous.map(tab => {
        if (tab.kind !== 'localExperiment' || tab.record.linkedSource || tab.workspaceId !== workspace?.id)
          return tab;
        const record = records.find(item => item.experimentId === tab.record.experimentId);
        return record ? { ...tab, record } : tab;
      }),
    );
  };
  const openContentTab = (tab: ContentTab): void => {
    setContentTabs(previous => {
      const existing = previous.find(item => tabKey(item) === tabKey(tab));
      if (!existing) return [...previous, tab];
      if (
        tab.kind !== 'config' &&
        tab.kind !== 'compare' &&
        tab.kind !== 'version' &&
        tab.kind !== 'experiment' &&
        tab.kind !== 'localExperiment'
      )
        return previous;
      const returnTo = activeTabKey === tabKey(tab) && 'returnTo' in existing ? existing.returnTo : tab.returnTo;
      return previous.map(item => (item === existing ? { ...tab, returnTo } : item));
    });
    activateTab(tab);
  };
  const openAgentRun = async (id: string) => {
    const scope = generation.current;
    try {
      const latest = await client.getRun(id);
      if (scope !== generation.current) return;
      setRuns(previous =>
        previous.some(item => item.id === latest.id)
          ? previous.map(item => (item.id === latest.id ? latest : item))
          : [latest, ...previous],
      );
      openContentTab({ kind: 'run', resource: id });
    } catch (error) {
      if (scope === generation.current) reportError(error);
    }
  };
  const closeContentTab = (tab: ContentTab): void => {
    const key = tabKey(tab);
    const index = contentTabs.findIndex(item => tabKey(item) === key);
    const remaining = contentTabs.filter(item => tabKey(item) !== key);
    setContentTabs(remaining);
    if (tab.kind === 'file' && tab.resource === file) {
      setFile(remaining.filter(item => item.kind === 'file').at(-1)?.resource ?? '');
    }
    if (tab.kind === 'run') runOrigins.current.delete(tab.resource);
    if (tab.kind === 'run' && tab.resource === selectedRunId) {
      setSelectedRunId(remaining.filter(item => item.kind === 'run').at(-1)?.resource);
    }
    if (activeTabKey !== key) return;
    if (tab.kind === 'insight') setInsightFromRail(false);
    const returnTo = 'returnTo' in tab ? remaining.find(item => tabKey(item) === tab.returnTo) : undefined;
    const neighbor = returnTo ?? remaining[index] ?? remaining.at(-1);
    if (neighbor) activateTab(neighbor);
    else {
      setExperimentsFullWidth(false);
      setActiveTabKey(undefined);
    }
  };
  const requestCloseTab = (tab: ContentTab): void => {
    if (tab.kind === 'file' && isFileDirty(tab.resource)) {
      setPendingClosePath(tab.resource);
      saveChangesDialog.current?.showModal();
      return;
    }
    closeContentTab(tab);
  };
  const [wideNav, setWideNav] = useState(true);
  const [gitWidth, setGitWidth] = useState(300);
  const [explorerWidth, setExplorerWidth] = useState(220);
  const [layout, setLayout] = useState(() => loadWorkbenchState('workbench.layout', createWorkbenchLayout()));
  const [versionSection, setVersionSection] = useState<VersionSection>('changes');
  const [changesRequest, requestChanges] = useState(0);
  const openConfig = () => {
    openContentTab({ kind: 'config', resource: '', returnTo: activeTabKey });
    setLayout(previous => ({ ...previous, sidebarVisible: true }));
  };
  const openChanges = useCallback(() => {
    setInsightFromRail(false);
    setLayout(previous => ({ ...previous, sidebarVisible: true }));
    setExperimentsFullWidth(false);
    setActiveNavigation('versions');
    setVersionSection('changes');
    requestChanges(n => n + 1);
  }, []);
  const magicBar = useRef<HTMLInputElement>(null);
  const [agentOpen, setAgentOpen] = useState(collaborationDesktop);
  const inbox = useCollaborationInbox(workspace?.kind === 'local' ? workspace.id : undefined);
  useEffect(() => {
    const current = document.querySelector('.content-tab.active');
    if (!current?.parentElement) return;
    const observer = new ResizeObserver(() => current.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    observer.observe(current.parentElement);
    return () => observer.disconnect();
  }, [activeTabKey]);
  const [agentWidth, setAgentWidth] = useState(collaborationDesktop ? 560 : 380);
  const [providerSettings, setProviderSettings] = useState(false);

  const [agentSettings, setAgentSettings] = useState(false);
  const [pluginSettings, setPluginSettings] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    if (settingsOpen || pendingClosePath || errorDialogOpen) return;
    const focusAgent = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return;
      if (document.querySelector('dialog[open]')) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        magicBar.current?.focus();
        return;
      }
      if (event.key.toLowerCase() !== 'l') return;
      event.preventDefault();
      setAgentOpen(true);
      document.querySelector<HTMLElement>('.agent-sidebar [data-agent-focus]')?.focus();
    };
    window.addEventListener('keydown', focusAgent, true);
    return () => window.removeEventListener('keydown', focusAgent, true);
  }, [settingsOpen, pendingClosePath, errorDialogOpen]);
  const [theme, setTheme] = useState<ThemeId>(() =>
    migrateLegacyThemeId(loadWorkbenchState('workbench.theme', defaultTheme.id)),
  );
  const [typography, setTypography] = useState(() =>
    normalizeTypography(
      loadWorkbenchState('workbench.typography', null),
      loadWorkbenchState('workbench.font', defaultFont.id),
    ),
  );
  const [locale, setLocale] = useState<LocaleId>(() => loadWorkbenchState('workbench.locale', 'zh-CN'));
  const [runtime, setRuntime] = useState<RuntimeId>(() => {
    // Older builds saved the initial Graph mode even without a user selection.
    const stored = loadWorkbenchState<string>('workbench.preferredRuntime', 'session');
    return stored === 'workflow' ? 'workflow' : 'session';
  });
  const [runLabel, setRunLabel] = useState('');
  const [runProgramPath, setRunProgramPath] = useState('');
  const [graphVariables, setGraphVariables] = useState<GraphVariableRow[]>([]);
  const [graphOptions, setGraphOptions] = useState<GraphRunParams>({});
  const replayModel = useRef<string>();
  const [graphModel, setGraphModel] = useState<SessionModelOption>();
  const [maxParallel, setMaxParallel] = useState('');
  const [runPrompt, setRunPrompt] = useState('');
  const [defaults, setDefaults] = useState(() => sessionDefaults(''));
  const [sessionEdits, setSessionEdits] = useState<Partial<SessionForm>>({});
  const editSession = (patch: Partial<SessionForm>) => setSessionEdits(current => ({ ...current, ...patch }));
  const {
    runtime: sessionRuntime,
    model: sessionModel,
    prompt: sessionPrompt,
    systemPrompt: sessionSystemPrompt,
    maxIterations: sessionMaxIterations,
    reviewerEnabled: sessionReviewerEnabled,
    ...sessionOptions
  } = { ...defaults, ...sessionEdits };
  const [loadingDefaults, setLoadingDefaults] = useState(false);
  const [sessionModels, setSessionModels] = useState<SessionModelOption[] | 'loading' | 'unavailable'>('loading');
  const [loadedModelRuntime, setLoadedModelRuntime] = useState<string>();
  const [reviewerModels, setReviewerModels] = useState<SessionModelOption[] | 'loading' | 'unavailable'>('loading');
  const [insightPath, setInsightPath] = useState('/');
  const [insightFailed, setInsightFailed] = useState(false);
  const [openingInsight, setOpeningInsight] = useState(false);
  const appContent = useRef<HTMLDivElement>(null);
  const importedToInsight = useRef(new Set<string>());
  const [checkedSessions, setCheckedSessions] = useState<Record<string, string>>({});
  const t = messages[locale];
  const displayRuns = useMemo(
    () =>
      runs.map(run => {
        if (run.runtimeId !== 'session') return run;
        const workflowId = sessionName(run, t.runDetail.handoff) || t.runDetail.mainAgent;
        return workflowId === run.workflowId ? run : { ...run, workflowId };
      }),
    [runs, t],
  );
  const english = locale === 'en-US';
  const defaultProgramPath =
    workspace && /\.ya?ml$/i.test(file) ? (workspace.kind === 'ssh' ? file : workspace.root + '/' + file) : '';
  const programPath = runProgramPath.trim() || defaultProgramPath;
  const prefix = workspace ? workspace.root.replace(/\/$/, '') + '/' : '';
  const relativeProgram = (
    prefix && programPath.startsWith(prefix) ? programPath.slice(prefix.length) : programPath
  ).replace(/^\.\//, '');
  const contextFile = configuring ? relativeProgram : activeTab?.kind === 'file' ? file : undefined;
  const editor = contextFile && Object.hasOwn(contents, contextFile) ? contextFile : undefined;
  const hasDrafts = Object.keys(contents).some(isFileDirty);

  const remoteCopy = remoteWorkspaceCopy(english);
  const remote = workspace?.kind === 'ssh';
  const disconnected = remote && !workspace.connected;
  const workspaceId = workspace?.id;
  const savedConfig = savedContents[sessionConfigFile];
  useEffect(() => {
    setSessionEdits({});
    setDefaults(sessionDefaults(''));
  }, [workspaceId]);
  useEffect(() => {
    if (!workspaceId || runtime !== 'session' || !configuring || disconnected || replay) return;
    let cancelled = false;
    setLoadingDefaults(true);
    void readSessionDefaults(workspaceId)
      .then(
        values => {
          if (!cancelled) setDefaults(values);
        },
        error => {
          if (cancelled) return;
          setDefaults(sessionDefaults(''));
          reportError(error, english ? 'Cannot read workflow-controller.yaml' : '无法读取 workflow-controller.yaml');
        },
      )
      .finally(() => {
        if (!cancelled) setLoadingDefaults(false);
      });
    return () => {
      cancelled = true;
      setLoadingDefaults(false);
    };
  }, [workspaceId, runtime, configuring, disconnected, replay, savedConfig, reportError, english]);
  const modelRuntime = runtime === 'workflow' ? graphOptions.runtime : sessionRuntime;
  const sessionModelOptions =
    modelRuntime === loadedModelRuntime && Array.isArray(sessionModels) ? sessionModels : [];
  const selectedModel = sessionModelOptions.find(
    option => option.model === (runtime === 'workflow' ? graphModel?.model : sessionModel),
  );
  const variables = Object.fromEntries(
    graphVariables.filter(row => row.key.trim()).map(row => [row.key.trim(), row.value]),
  );
  const params: GraphRunParams = { ...graphOptions };
  if (Object.keys(variables).length) params.variables = JSON.stringify(variables);
  if (runPrompt.trim()) params.starting_prompt = runPrompt.trim();
  if (graphOptions.runtime && graphModel) {
    params.model = graphModel.model;
    params.provider_index = graphModel.providerIndex;
  }
  const parsedMaxParallel = Number.parseInt(maxParallel, 10);

  const applyDraft = useRef<ApplyDraft>();
  const chat = useAgentChat(
    workspace,
    editor,
    locale,
    reportError,
    openChanges,
    editor ? contents[editor] : '',
    {
      dirty: hasDrafts || checkingOut,
      params,
      label: runLabel.trim() || (editor ? fileName(editor) : ''),
      maxParallel: parsedMaxParallel >= 1 ? parsedMaxParallel : undefined,
    },
    runtime,
    inbox,
    checkingOut || Boolean(editor && isFileDirty(editor)),
    ({ file: path, before, next, version }) => {
      if (
        !workspace ||
        checkingOut ||
        changingWorkspace.current ||
        configuring ||
        activeTab?.kind !== 'file' ||
        activeTab.resource !== editor ||
        savingFiles.current.has(path) ||
        fileRequests.current.has(path) ||
        isFileDirty(path) ||
        (Object.hasOwn(contents, path) && contents[path] !== before) ||
        (workspace.kind === 'ssh' && !version)
      )
        return false;
      selection.current = undefined;
      versions.current[path] = version;
      // Switch Monaco to the checked snapshot before recording a single undoable edit.
      flushSync(() => {
        setContents(previous => ({ ...previous, [path]: before }));
        setSavedContents(previous => ({ ...previous, [path]: before }));
        openContentTab({ kind: 'file', resource: path });
      });
      return !!applyDraft.current?.(path, before, next);
    },
    (file, before, after) =>
      !checkingOut &&
      !changingWorkspace.current &&
      !configuring &&
      activeTab?.kind === 'file' &&
      activeTab.resource === file &&
      !!applyDraft.current?.(file, before, after),
  );
  const reviewerModel = Array.isArray(reviewerModels)
    ? reviewerModels.find(option =>
        sessionOptions.reviewer_provider_index !== undefined
          ? option.providerIndex === sessionOptions.reviewer_provider_index
          : option.model === sessionOptions.reviewer_model,
      )
    : undefined;
  const hasReviewerModel = sessionOptions.reviewer_provider_index !== undefined || !!sessionOptions.reviewer_model;
  const thinkingMode = sessionOptions.reviewer_thinking_mode;
  const reviewerThinkingMode =
    thinkingMode && reviewerModel?.thinkingModes?.includes(thinkingMode) ? thinkingMode : undefined;
  const loadingSelection =
    runtime === 'workflow'
      ? !!modelRuntime && sessionModels === 'loading'
      : loadingDefaults || (sessionReviewerEnabled && hasReviewerModel && reviewerModels === 'loading');
  const sessionModelPlaceholder =
    sessionModels === 'loading'
      ? t.sessionModelsLoading
      : sessionModels === 'unavailable'
        ? t.sessionModelsUnavailable
        : sessionModelOptions.length
          ? t.sessionSelectModel
          : t.sessionModelsEmpty;
  const selectedTheme = themes.find(item => item.id === theme) ?? defaultTheme;
  const selectedFont = resolveFont(typography.interfaceFont);
  const editorFont = resolveFont(typography.editorFont);
  const services = useRef(createWorkbenchServices()).current;
  const commands = services.get(WorkbenchCommandService);
  const editorLayout = layout.editorLayout;
  const splitDirection = editorLayout.groups.length > 1 ? editorLayout.orientation : 'none';
  useEffect(() => saveWorkbenchState('workbench.layout', layout), [layout]);
  useEffect(() => saveWorkbenchState('workbench.theme', theme), [theme]);
  useEffect(() => saveWorkbenchState('workbench.typography', typography), [typography]);
  useEffect(() => saveWorkbenchState('workbench.locale', locale), [locale]);
  const loadWorkspaceDirectory = useCallback(
    async (target: Workspace, scope: number, path: string): Promise<WorkspaceNode[] | undefined> => {
      const entries = await window.workbench.listTree(target.id, path);
      if (scope !== generation.current) return;
      const directories = workspaceDirectories.current;
      if (path && !directories.get(parentDirectory(path))?.some(node => node.type === 'dir' && node.path === path))
        return;
      directories.set(path, entries);
      const prefix = path ? path + '/' : '';
      const children = new Set(entries.filter(node => node.type === 'dir').map(node => node.path));
      for (const cached of directories.keys()) {
        if (cached === path || !cached.startsWith(prefix)) continue;
        const child = cached.slice(prefix.length).split('/', 1)[0];
        if (!children.has(prefix + child)) directories.delete(cached);
      }
      setTree([...directories.values()].flat());
      return entries;
    },
    [],
  );
  const loadWorkspaceTree = useCallback(
    async (target: Workspace, scope: number): Promise<void> => {
      await loadWorkspaceDirectory(target, scope, '');
    },
    [loadWorkspaceDirectory],
  );
  const refreshRuns = async (attempts = 1): Promise<void> => {
    const scope = generation.current;
    const id = ++runReadId.current;
    setRunRead('loading');
    for (let attempt = 0; attempt < attempts && scope === generation.current; attempt += 1) {
      try {
        const next = await client.listRuns();
        if (scope !== generation.current) return;
        if (id !== runReadId.current) return;
        setRunRead('ready');
        setRuns(next);
        return;
      } catch (error) {
        if (scope !== generation.current) return;
        if (id !== runReadId.current) return;
        if (attempt === attempts - 1) {
          setRunRead('error');
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  };
  useEffect(() => {
    return window.workbench.onDisconnected(id => {
      const current = currentWorkspace.current;
      if (current?.kind !== 'ssh' || current.id !== id || !current.connected) return;
      const next = { ...current, connected: false };
      currentWorkspace.current = next;
      setWorkspace(next);
      reportError(t.sshDisconnectedMessage, remoteCopy.disconnected, {
        label: remoteCopy.reconnect,
        run: () => {
          if (currentWorkspace.current === next) reconnectAction.current();
        },
      });
    });
  }, [remoteCopy.disconnected, remoteCopy.reconnect, reportError, t.sshDisconnectedMessage]);
  useEffect(() => {
    const scope = generation.current;
    void window.workbench
      .getWorkspace()
      .then(async current => {
        if (scope !== generation.current) return;
        currentWorkspace.current = current;
        setWorkspace(current);
        if (current) await loadWorkspaceTree(current, scope);
      })
      .catch(error => {
        if (scope === generation.current) reportError(error);
      });
    if (!collaborationDesktop) {
      void refreshRuns(6).catch(error => {
        if (scope === generation.current) reportError(error);
      });
    }
    return () => {
      generation.current += 1;
    };
  }, [loadWorkspaceTree, reportError]);
  useEffect(() => {
    if (!modelRuntime || !configuring || settingsOpen || disconnected) return;

    let cancelled = false;
    setSessionModels('loading');
    void (async () => {
      try {
        const options = await window.executionBackend.listSessionModels(modelRuntime);
        if (cancelled) return;
        setLoadedModelRuntime(modelRuntime);
        setSessionModels(options);
        if (runtime === 'workflow') {
          const requested = replayModel.current;
          replayModel.current = undefined;
          setGraphModel(current => options.find(option => option.model === (requested ?? current?.model)));
        }
      } catch (error) {
        if (cancelled) return;
        reportError(error, t.sessionModelsUnavailable);
        setSessionModels('unavailable');
        if (runtime === 'workflow') {
          replayModel.current = undefined;
          setGraphModel(undefined);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    runtime,
    modelRuntime,
    configuring,
    settingsOpen,
    workspace?.id,
    disconnected,
    reportError,
    t.sessionModelsUnavailable,
  ]);
  useEffect(() => {
    if (runtime !== 'session' || !configuring || settingsOpen || disconnected) return;
    let cancelled = false;
    setReviewerModels('loading');
    void window.executionBackend.listReviewerModels().then(
      options => {
        if (!cancelled) setReviewerModels(options);
      },
      error => {
        if (cancelled) return;
        reportError(error, t.sessionModelsUnavailable);
        setReviewerModels('unavailable');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [runtime, configuring, settingsOpen, workspace?.id, disconnected, reportError, t.sessionModelsUnavailable]);
  useEffect(() => {
    if (!selectedRunId) return;
    const scope = generation.current;
    let pending: RunEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let refreshVersion = 0;
    const flushEvents = (): void => {
      const batch = pending;
      pending = [];
      if (!batch.length || scope !== generation.current) return;
      setEventsByRun(previous => {
        const current = previous[selectedRunId] ?? [];
        const combined = new Map(current.map(event => [runEventKey(event), event]));
        for (const event of batch) combined.set(runEventKey(event), event);
        if (combined.size === current.length) return previous;
        return {
          ...previous,
          [selectedRunId]: [...combined.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)),
        };
      });
    };
    const refreshRun = (): void => {
      const version = ++refreshVersion;
      void client
        .getRun(selectedRunId)
        .then(async latest => {
          if (!active || version !== refreshVersion || scope !== generation.current) return;
          setRuns(previous => previous.map(item => (item.id === latest.id ? latest : item)));
          const importKey = JSON.stringify([latest.id, latest.createdAt]);
          if (
            currentWorkspace.current?.kind !== 'ssh' &&
            isTerminalRun(latest) &&
            !importedToInsight.current.has(importKey)
          ) {
            importedToInsight.current.add(importKey);
            try {
              if (latest.runtimeId === 'session') {
                await window.executionBackend.importToInsight(latest.id);
              } else {
                const sessions = await window.executionBackend.getRunSessions(latest.id);
                for (const session of sessions) {
                  if (!active || scope !== generation.current) break;
                  await window.executionBackend.importToInsight(session.session_id);
                }
              }
            } catch {
              // Observability import is best-effort; the run view stays usable.
            } finally {
              // Read the first turn only after import settles. An earlier import may still be available.
              if (latest.runtimeId === 'session' && scope === generation.current)
                setCheckedSessions(previous => ({ ...previous, [latest.id]: latest.createdAt }));
            }
          }
        })
        .catch(() => {
          /* A subsequent poll will retry. */
        });
    };
    const unsubscribe = client.subscribeRunEvents(selectedRunId, event => {
      if (scope !== generation.current) return;
      pending.push(event);
      timer ??= setTimeout(() => {
        timer = undefined;
        flushEvents();
        refreshRun();
      }, 150);
    });
    return () => {
      active = false;
      unsubscribe();
      clearTimeout(timer);
      flushEvents();
    };
  }, [selectedRunId]);
  useEffect(() => {
    if (
      disconnected ||
      activeTab?.kind !== 'insight' ||
      settingsOpen ||
      pendingClosePath ||
      errorDialogOpen ||
      insightFailed
    ) {
      void window.insight.hide();
      return;
    }
    const node = appContent.current;
    if (!node) return;
    const bounds = () => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    };
    let active = true;
    const handleLoadFailure = (error: unknown): void => {
      if (!active) return;
      active = false;
      setInsightFailed(true);
      reportError(error, t.insightLoadFailed);
    };
    const unsubscribe = window.insight.onLoadFailed(handleLoadFailure);
    void window.insight.show(insightPath, bounds(), selectedTheme.colorScheme === 'dark').catch(handleLoadFailure);
    const observer = new ResizeObserver(() => {
      void window.insight.updateBounds(bounds());
    });
    observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
      unsubscribe();
    };
  }, [
    activeTab?.kind,
    insightPath,
    selectedTheme.colorScheme,
    settingsOpen,
    pendingClosePath,
    disconnected,
    workspace,
    errorDialogOpen,
    insightFailed,
    reportError,
    t.insightLoadFailed,
  ]);
  useEffect(() => {
    Object.entries(selectedTheme.tokens).forEach(([name, value]) =>
      document.documentElement.style.setProperty('--theme-' + name, value),
    );
    // Workbench body text is 0.75rem. Keep headings and captions proportional.
    document.documentElement.style.fontSize =
      (typography.interfaceSize * 16) / defaultTypography.interfaceSize + 'px';
    document.documentElement.style.setProperty('--app-font', selectedFont.family);
    document.documentElement.style.setProperty('color-scheme', selectedTheme.colorScheme);
  }, [selectedFont, selectedTheme, typography.interfaceSize]);
  useEffect(() => window.setNativeColorScheme(selectedTheme.colorScheme), [selectedTheme.colorScheme]);
  const splitEditor = (direction: 'none' | 'horizontal' | 'vertical'): void => {
    commands.register('workbench.splitEditor', () => {
      if (direction === 'none') {
        setLayout(previous => ({ ...previous, editorLayout: createEditorGroupLayout() }));
        return;
      }
      setLayout(previous => ({
        ...previous,
        editorLayout: splitEditorGroup(previous.editorLayout, direction as EditorGroupOrientation),
      }));
    });
    commands.execute('workbench.splitEditor');
  };
  const navigate = (item: NavigationEntry): void => {
    commands.register('workbench.navigate', () => {
      if (item.kind !== 'sidebar') {
        const openDestination: Record<Exclude<NavigationId, SidebarId>, () => void> = {
          experiments: () => {
            openContentTab(catalogTab);
            setScoreRevision(r => r + 1);
          },
          settings: () => setSettingsOpen(true),
          insight: () => {
            if (activeTab?.kind === 'insight') {
              setInsightFromRail(false);
              const previousTab =
                contentTabs.find(tab => tabKey(tab) === lastRegularTabKey.current) ??
                contentTabs.filter(tab => tab.kind !== 'insight').at(-1);
              if (previousTab) activateTab(previousTab);
              else setActiveTabKey(undefined);
            } else {
              setInsightFromRail(true);
              openContentTab(insightTab);
            }
          },
        };
        openDestination[item.id]();
        return;
      }
      if (
        item.id === 'runs' &&
        (!configuring || activeNavigation !== 'runs' || !layout.sidebarVisible || insightFromRail || experimentView)
      ) {
        openConfig();
        return;
      }
      setLayout(previous => ({
        ...previous,
        sidebarVisible: item.id !== activeNavigation || insightFromRail || experimentView || !previous.sidebarVisible,
      }));
      setInsightFromRail(false);
      setExperimentsFullWidth(false);
      setActiveNavigation(item.id);
      if (item.id !== 'runs' && !activeTab) setLanding('home');
    });
    commands.execute('workbench.navigate');
  };

  const updateEditorContent = (path: string, value: string): void => {
    if (changingWorkspace.current) return;
    changedFiles.current.set(path, Symbol());
    setContents(previous => ({ ...previous, [path]: value }));
  };
  const readFile = async (
    target: Workspace,
    name: string,
    scope: number,
    keepDraft = false,
    metadataOnly = false,
  ): Promise<void> => {
    const request = Symbol();
    const edit = changedFiles.current.get(name);
    fileRequests.current.set(name, request);
    try {
      const result = await window.workbench.readFile(target.id, name);
      if (scope !== generation.current || fileRequests.current.get(name) !== request || savingFiles.current.has(name))
        return;
      if (keepDraft && changedFiles.current.get(name) !== edit) return;
      versions.current[name] = result.version;
      if (!metadataOnly) setContents(previous => ({ ...previous, [name]: result.content }));
      setSavedContents(previous => ({ ...previous, [name]: result.content }));
    } finally {
      if (fileRequests.current.get(name) === request) fileRequests.current.delete(name);
    }
  };
  const refreshRemoteDirectories = async (
    target: Workspace,
    scope: number,
    paths: string[],
  ): Promise<WorkspaceNode[]> => {
    let failure: unknown;
    // Parents are cached first. Refreshing them can remove vanished children from the cache.
    for (const path of paths) {
      if (scope !== generation.current) break;
      if (!workspaceDirectories.current.has(path)) continue;
      try {
        await loadWorkspaceDirectory(target, scope, path);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
    return [...workspaceDirectories.current.values()].flat();
  };
  const saveFile = async (name: string): Promise<void> => {
    const target = currentWorkspace.current;
    const draft = contents[name];
    if (!target || draft === undefined || !isFileDirty(name)) return;
    if (savingFiles.current.has(name))
      throw new Error(english ? 'This file is already being saved.' : '正在保存此文件。');
    const scope = generation.current;
    savingFiles.current.add(name);
    fileRequests.current.delete(name);
    try {
      const result = await window.workbench.writeFile(target.id, name, draft, versions.current[name]);
      if (scope !== generation.current) return;
      versions.current[name] = result.version;
      setSavedContents(previous => ({ ...previous, [name]: result.content }));
    } finally {
      savingFiles.current.delete(name);
    }
  };
  const save = async (path: string): Promise<void> => {
    try {
      await saveFile(path);
    } catch (error) {
      reportError(error);
    }
  };
  const reconnectWorkspace = async (): Promise<void> => {
    if (changingWorkspace.current || savingFiles.current.size || runInFlight.current) return;
    changingWorkspace.current = true;
    const scope = generation.current;
    try {
      setReconnecting(true);
      const next = await window.workbench.reconnect();
      if (scope !== generation.current) return;
      currentWorkspace.current = next;
      const [, files] = await Promise.allSettled([
        refreshRuns().catch(error => {
          if (scope === generation.current) reportError(error);
        }),
        (async () => {
          await loadWorkspaceTree(next, scope);
          await refreshRemoteDirectories(next, scope, [...workspaceDirectories.current.keys()].filter(Boolean));
          const openFiles = contentTabs.filter(tab => tab.kind === 'file' && !isFileDirty(tab.resource));
          await Promise.all(openFiles.map(tab => readFile(next, tab.resource, scope, true)));
        })(),
      ]);
      if (scope !== generation.current || currentWorkspace.current !== next) return;
      setWorkspace(next);
      if (files.status === 'rejected') throw files.reason;
    } finally {
      changingWorkspace.current = false;
      setReconnecting(false);
    }
  };
  useEffect(() => {
    reconnectAction.current = () => void reconnectWorkspace().catch(reportError);
  });
  const selectFile = async (nextFile: string): Promise<void> => {
    const target = currentWorkspace.current;
    if (!target || changingWorkspace.current) return;
    const scope = generation.current;
    const selected = Symbol();
    selection.current = selected;
    try {
      if (
        !Object.prototype.hasOwnProperty.call(contents, nextFile) ||
        (target.kind === 'ssh' && target.connected && !isFileDirty(nextFile))
      ) {
        await readFile(target, nextFile, scope, true);
      }
      if (scope === generation.current && selection.current === selected)
        openContentTab({ kind: 'file', resource: nextFile });
    } catch (error) {
      if (scope === generation.current && selection.current === selected) reportError(error);
    }
  };
  const openedDemo = useRef(false);
  useEffect(() => {
    if (!collaborationDesktop || !workspace || openedDemo.current) return;
    openedDemo.current = true;
    void selectFile('build.yaml');
  });
  const withSavedWorkspace = async <T,>(operation: (target: Workspace) => Promise<T>): Promise<T> => {
    const target = currentWorkspace.current;
    if (!target || changingWorkspace.current || runInFlight.current || savingFiles.current.size) {
      throw new Error(t.versionPage.busy);
    }
    if (hasDrafts) throw new Error(t.versionPage.dirty);
    changingWorkspace.current = true;
    setCheckingOut(true);
    try {
      return await operation(target);
    } finally {
      changingWorkspace.current = false;
      setCheckingOut(false);
    }
  };
  const checkoutToEditor = (
    kind: WorkspaceVersionKind,
    version: string | (() => Promise<string>),
    remote?: string,
    expectedCommit?: string,
  ): Promise<void> =>
    withSavedWorkspace(async target => {
      const name = typeof version === 'string' ? version : await version();
      const next = await window.workbench.checkoutVersion(target.id, kind, name, remote, expectedCommit);
      setReplay(undefined);
      setExclusiveRun(true);
      if (next.id === target.id) {
        setActiveNavigation('workbench');
        return;
      }
      const scope = ++generation.current;
      currentWorkspace.current = next;
      setWorkspace(next);
      workspaceDirectories.current.clear();
      fileRequests.current.clear();
      changedFiles.current.clear();
      versions.current = Object.create(null);
      setContents({});
      setSavedContents({});
      setPendingFileAction(undefined);
      setTree([]);
      setContentTabs(previous => previous.filter(tab => tab.kind === 'run' || tab.kind === 'insight'));
      setActiveTabKey(undefined);
      setLanding('home');
      setRunRead('ready');
      runOrigins.current.clear();
      setExperimentsFullWidth(false);
      setFile('');
      setRunProgramPath('');
      setActiveNavigation('workbench');
      setLayout(previous => ({ ...previous, sidebarVisible: true }));
      await loadWorkspaceTree(next, scope).catch(reportError);
      if (file) {
        const exists = await readFile(next, file, scope).then(
          () => true,
          () => false,
        );
        if (exists) openContentTab({ kind: 'file', resource: file });
      }
    });
  const checkoutExperiment = (runId: string, createdAt: string, experimentId?: string) =>
    checkoutToEditor('local-experiment', async () => {
      const saved = await window.executionBackend.commitExperiment(
        runId,
        createdAt,
        t.evidence.experimentDefaultMessage + ' ' + runId,
        experimentId,
      );
      if (saved.experiment?.state !== 'committed') throw new Error(t.evidence.experimentUnavailable);
      return saved.experiment.commit;
    });
  const expandWorkspaceDirectory = (path: string): void => {
    const target = currentWorkspace.current;
    if (!target || (target.kind === 'ssh' && !target.connected) || workspaceDirectories.current.has(path)) return;
    const scope = generation.current;
    void loadWorkspaceDirectory(target, scope, path).catch(error => {
      if (scope === generation.current) reportError(error);
    });
  };
  const entryHasDraft = (entry: WorkspaceEntry): boolean =>
    Object.keys(contents).some(name => entryIncludes(entry, name) && isFileDirty(name));
  const mutateWorkspaceEntry = async (entry: WorkspaceEntry, mutation: WorkspaceEntryMutation): Promise<void> => {
    const target = currentWorkspace.current;
    if (!target || changingWorkspace.current) throw new Error('The active workspace changed.');
    const parent = parentDirectory(entry.path);
    if (mutation.kind === 'create') {
      const scope = generation.current;
      await window.workbench.mutateEntry(target.id, entry, mutation);
      if (scope === generation.current) await loadWorkspaceDirectory(target, scope, parent);
      return;
    }
    const nextPath = mutation.kind === 'rename' ? (parent ? parent + '/' : '') + mutation.name : undefined;
    if (nextPath === entry.path) return;
    const destination = nextPath ? { ...entry, path: nextPath } : undefined;
    const affected = (name: string): boolean =>
      entryIncludes(entry, name) || Boolean(destination && entryIncludes(destination, name));
    if ((entry.type === 'file' && isFileDirty(entry.path)) || (destination && entryHasDraft(destination))) {
      throw new Error(t.saveBeforeFileAction);
    }
    if ([...savingFiles.current].some(affected)) throw new Error(t.waitForFileOperation);
    const renamedPath = (name: string): string => nextPath + name.slice(entry.path.length);
    const paths = new Set([
      entry.path,
      ...Object.keys(contents).filter(affected),
      ...[...fileRequests.current.keys()].filter(affected),
    ]);
    if (destination) {
      paths.add(destination.path);
      for (const name of [...paths]) if (entryIncludes(entry, name)) paths.add(renamedPath(name));
    }
    const editsBefore = new Map([...paths].map(name => [name, changedFiles.current.get(name)]));
    const scope = generation.current;
    selection.current = undefined;
    for (const name of paths) {
      savingFiles.current.add(name);
      fileRequests.current.delete(name);
    }
    try {
      await window.workbench.mutateEntry(target.id, entry, mutation);
    } catch (error) {
      if (entry.type === 'dir' && mutation.kind === 'delete' && scope === generation.current) {
        const directories = [...workspaceDirectories.current.keys()].filter(
          name => name === parent || entryIncludes(entry, name),
        );
        await refreshRemoteDirectories(target, scope, directories).catch(() => undefined);
      }
      throw error;
    } finally {
      for (const name of paths) savingFiles.current.delete(name);
    }
    if (scope !== generation.current) return;

    selection.current = undefined;
    const editedDuringRename = new Set(
      [...paths].filter(name => editsBefore.get(name) !== changedFiles.current.get(name)),
    );
    const draftVersions = new Map<string, string | undefined>();
    if (nextPath && entry.type === 'dir') {
      for (const name of paths) {
        if (entryIncludes(entry, name) && (isFileDirty(name) || editedDuringRename.has(name))) {
          // Moving the folder leaves each child file’s version intact. Keep its original save baseline.
          draftVersions.set(name, versions.current[name]);
        }
      }
    }
    for (const name of paths) {
      delete versions.current[name];
      changedFiles.current.set(name, Symbol());
      fileRequests.current.delete(name);
    }
    for (const [name, version] of draftVersions) versions.current[renamedPath(name)] = version;

    const movedTabs = contentTabs.filter(tab => tab.kind === 'file' && entryIncludes(entry, tab.resource));
    const movedPaths = new Set(movedTabs.map(tab => tab.resource));
    const updateCache = (previous: Record<string, string>): Record<string, string> =>
      Object.fromEntries(
        Object.entries(previous).flatMap(([name, value]) => {
          if (!affected(name)) return [[name, value]];
          return nextPath && movedPaths.has(name) ? [[renamedPath(name), value]] : [];
        }),
      );
    setContents(updateCache);
    setSavedContents(updateCache);
    const updateTabs = (previous: ContentTab[]): ContentTab[] => {
      const newPaths = new Set(
        nextPath
          ? previous
              .filter(tab => tab.kind === 'file' && entryIncludes(entry, tab.resource))
              .map(tab => renamedPath(tab.resource))
          : [],
      );
      return previous.flatMap(tab => {
        if (tab.kind !== 'file') return [tab];
        if (entryIncludes(entry, tab.resource))
          return nextPath ? [{ ...tab, resource: renamedPath(tab.resource) }] : [];
        return newPaths.has(tab.resource) ? [] : [tab];
      });
    };
    setContentTabs(updateTabs);
    const updateFileKey = (key?: string): string | undefined => {
      if (!key?.startsWith('file:') || !entryIncludes(entry, key.slice(5))) return key;
      return nextPath ? tabKey({ kind: 'file', resource: renamedPath(key.slice(5)) }) : undefined;
    };
    lastRegularTabKey.current = updateFileKey(lastRegularTabKey.current);
    if (nextPath) {
      setFile(previous => (entryIncludes(entry, previous) ? renamedPath(previous) : previous));
      setActiveTabKey(updateFileKey);
    } else {
      const nextTabs = updateTabs(contentTabs);
      if (entryIncludes(entry, file)) setFile(nextTabs.filter(tab => tab.kind === 'file').at(-1)?.resource ?? '');
      if (activeTab?.kind === 'file' && movedPaths.has(activeTab.resource)) {
        const next = nextTabs[contentTabs.indexOf(activeTab)] ?? nextTabs.at(-1);
        if (next) activateTab(next);
        else setActiveTabKey(undefined);
      }
    }
    const updates = await Promise.allSettled([
      loadWorkspaceDirectory(target, scope, parent),
      ...movedTabs.flatMap(tab => {
        if (!nextPath || draftVersions.has(tab.resource)) return [];
        const name = renamedPath(tab.resource);
        return [readFile(target, name, scope, true, editedDuringRename.has(tab.resource))];
      }),
    ]);
    for (const update of updates) {
      if (scope === generation.current && update.status === 'rejected') reportError(update.reason);
    }
  };

  syncRemoteFiles.current = async (id, change) => {
    const target = currentWorkspace.current;
    if (changingWorkspace.current || target?.kind !== 'ssh' || !target.connected || target.id !== id) return;
    const scope = generation.current;
    const candidates = (change.paths ?? Object.keys(contents))
      .filter(
        name =>
          Object.prototype.hasOwnProperty.call(contents, name) &&
          !isFileDirty(name) &&
          !savingFiles.current.has(name),
      )
      .map(name => ({ name, edit: changedFiles.current.get(name) }));
    const changedDirectories = change.paths && new Set(change.paths.map(parentDirectory));
    const nodes = change.tree
      ? await refreshRemoteDirectories(
          target,
          scope,
          [...workspaceDirectories.current.keys()].filter(
            path => !changedDirectories || changedDirectories.has(path),
          ),
        )
      : undefined;
    if (scope !== generation.current) return;
    const existing = nodes && new Set(nodes.filter(node => node.type === 'file').map(node => node.path));
    await Promise.all(
      candidates
        .filter(
          ({ name, edit }) =>
            (!existing || existing.has(name)) &&
            changedFiles.current.get(name) === edit &&
            !savingFiles.current.has(name),
        )
        .map(({ name }) => readFile(target, name, scope, true)),
    );
  };
  useEffect(() => {
    let pending: { id: string; tree: boolean; paths: Set<string> | null } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const schedule = (): void => {
      if (running || timer || !pending) return;
      timer = setTimeout(() => {
        timer = undefined;
        const batch = pending;
        pending = undefined;
        if (!batch) return;
        const scope = generation.current;
        running = true;
        void syncRemoteFiles
          .current?.(batch.id, { tree: batch.tree, paths: batch.paths && [...batch.paths] })
          .catch(error => {
            if (scope === generation.current) reportError(error);
          })
          .finally(() => {
            running = false;
            schedule();
          });
      }, 150);
    };
    const enqueue = (id: string, change: WorkspaceFileChange): void => {
      if (currentWorkspace.current?.id !== id) return;
      if (pending?.id !== id) pending = { id, tree: false, paths: new Set() };
      pending.tree ||= change.tree;
      if (change.paths === null) pending.paths = null;
      else for (const path of change.paths) pending.paths?.add(path);
      schedule();
    };
    queueFileSync.current = enqueue;
    const unsubscribe = window.workbench.onFilesChanged(enqueue);
    return () => {
      clearTimeout(timer);
      pending = undefined;
      queueFileSync.current = undefined;
      unsubscribe();
    };
  }, [reportError]);
  const finishFileClose = async (saveChanges: boolean): Promise<void> => {
    const path = pendingClosePath;
    if (!path || savingBeforeClose) return;
    if (saveChanges) {
      setSavingBeforeClose(true);
      try {
        await saveFile(path);
      } catch (error) {
        reportError(error, t.saveFileFailed);
        return;
      } finally {
        setSavingBeforeClose(false);
      }
    } else {
      setContents(previous => ({ ...previous, [path]: savedContents[path] }));
    }
    closeContentTab({ kind: 'file', resource: path });
    saveChangesDialog.current?.close();
  };
  const changeSessionRuntime = (value: string): void => {
    editSession({ runtime: value, model: '' });
    setSessionModels('loading');
  };
  const changeGraphOptions = (options: GraphRunParams): void => {
    if (options.runtime !== graphOptions.runtime) {
      replayModel.current = undefined;
      setGraphModel(undefined);
      setSessionModels('loading');
    }
    setGraphOptions(options);
  };
  const configureReplay = async (entry: CatalogEntry, original: boolean) => {
    if (!workspace || disconnected) return;
    const record = 'local' in entry ? entry.local : entry.record.report;
    const { draft, recipe } =
      'local' in entry ? recipeFor(workspace.id, record) : { draft: undefined, recipe: undefined };
    const name = experimentNotes(
      'remote' in entry ? (entry.record.notesOwner ?? workspace.id) : workspace.id,
      record,
      'remote' in entry ? entry.remote : undefined,
    ).name;
    const commit = original ? record.sourceCommit : undefined;
    if (original && !commit) throw new Error(t.catalog.missing);
    if (commit) await checkoutToEditor('commit', commit, undefined, commit);
    const target = currentWorkspace.current;
    if (!target) return;
    const engine = recipe?.runtime ?? (record.workflowPath ? 'workflow' : 'session');
    const { variables, starting_prompt, model, ...options } = draft?.params ?? {};
    setRuntime(engine);
    setRunProgramPath(record.workflowPath ?? '');
    setRunLabel(name);
    delete options.provider_index;
    setGraphOptions({ ...options, runtime: engine === 'workflow' ? recipe?.engine : undefined });
    setGraphVariables(Object.entries<string>(JSON.parse(variables || '{}')).map(([key, value]) => ({ key, value })));
    const requested = engine === 'workflow' ? (model ?? recipe?.model) : undefined;
    const match =
      recipe?.engine === loadedModelRuntime
        ? sessionModelOptions.find(option => option.model === requested)
        : undefined;
    replayModel.current = match ? undefined : requested;
    setGraphModel(match);
    setMaxParallel(recipe?.parallel?.toString() ?? '');
    setRunPrompt(starting_prompt ?? '');
    if (engine === 'session') {
      setSessionEdits({
        ...sessionDefaults(''),
        runtime: recipe?.engine ?? 'claude_sdk',
        model: draft?.model ?? recipe?.model ?? '',
        prompt: draft?.prompt ?? '',
        systemPrompt: draft?.systemPrompt ?? '',
        maxIterations: draft?.maxIterations?.toString() ?? '',
        reviewerEnabled: !!draft?.reviewerEnabled,
        ...draft?.sessionOptions,
      });
    }
    setExclusiveRun(true);
    setReplay({
      origin: { id: 'id' in record ? record.id : record.experimentId, name, runId: record.runId },
      missing: !draft,
      commit,
    });
    openConfig();
  };
  const isolationRef = useRef<HTMLInputElement>(null);
  type GitWarning = 'noRepository' | 'noCurrentCommit' | 'uncommitted';
  const [gitWarning, setGitWarning] = useState<GitWarning>();
  const gitWarnings = {
    noRepository: t.versionPage.noRepository,
    noCurrentCommit: t.versionPage.noCurrentCommit,
    uncommitted: t.evidence.uncommitted,
  };
  const gitRequest = useRef<symbol>();
  const [reviewedInput, setReviewedInput] = useState<InputSnapshot>();
  const readGitInput = useCallback(
    async (id: string): Promise<InputSnapshot | GitWarning> => {
      const version = await window.workbench.listVersions(id);
      if (!version) return 'noRepository';
      if (!version.commit) return 'noCurrentCommit';
      const paths = version.changes.filter(change => change.inWorkspace).map(change => change.path);
      if (replay?.commit && paths.length) return 'uncommitted';
      return { base: version.commit, paths };
    },
    [replay?.commit],
  );
  useEffect(() => {
    setGitWarning(undefined);
    if (!configuring || !exclusiveRun || !workspace || disconnected || checkingOut || hasDrafts) return;
    const refresh = () => {
      if (runInFlight.current) return;
      const request = Symbol();
      gitRequest.current = request;
      // A failed background check is retried and reported when the user requests a review.
      void readGitInput(workspace.id).then(
        warning => {
          if (request === gitRequest.current) setGitWarning(typeof warning === 'string' ? warning : undefined);
        },
        () => {},
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      gitRequest.current = undefined;
      window.removeEventListener('focus', refresh);
    };
  }, [configuring, exclusiveRun, workspace, disconnected, checkingOut, hasDrafts, readGitInput]);
  const reportIsolationConflict = (warning: GitWarning) => {
    setGitWarning(warning);
    reportError(gitWarnings[warning], t.evidence.isolationBlocked, { label: t.openGit, run: openChanges });
  };
  const startRun = async (showReview?: () => void): Promise<void> => {
    if (!workspace) return;
    if (changingWorkspace.current || runInFlight.current || disconnected || reviewRuns || loadingSelection) return;
    if (replay && !exclusiveRun) {
      reportError(
        english ? 'Enable isolation or detach the source experiment.' : '请启用隔离工作区运行，或解除来源关联。',
        t.runStartFailed,
      );
      return;
    }
    const isolated = exclusiveRun;
    if (runtime === 'workflow' && !programPath) {
      reportError(t.workflowFileRequired, t.runStartFailed);
      return;
    }
    if (runtime === 'workflow' && !/\.ya?ml$/i.test(programPath)) {
      reportError(
        english
          ? 'Choose a YAML file (.yaml or .yml) to run a Graph.'
          : '请选择 YAML 文件（.yaml 或 .yml）运行 Graph。',
        t.runStartFailed,
      );
      return;
    }
    if (isolated && hasDrafts) {
      reportError(t.evidence.unsaved, t.evidence.isolationBlocked);
      return;
    }
    const scope = generation.current;
    runInFlight.current = true;
    if (!showReview) setStartingRun(true);
    let submitted = false;
    const create = async (input: Parameters<typeof client.createRun>[0]) => {
      if (replay?.commit) {
        const version = await window.workbench.listVersions(workspace.id);
        if (version?.commit !== replay.commit)
          throw new Error(english ? 'Source version changed.' : '来源版本已变化，请重新选择实验。');
      }
      const run = await client.createRun(input);
      rememberRun(run, input, replay?.origin);
      return run;
    };
    let created: Run;
    try {
      if (showReview && isolated) {
        const request = Symbol();
        gitRequest.current = request;
        const reviewed = await readGitInput(workspace.id);
        if (scope !== generation.current || request !== gitRequest.current) return;
        if (typeof reviewed === 'string') return reportIsolationConflict(reviewed);
        setReviewedInput(reviewed);
        setGitWarning(undefined);
      }
      if (runtime === 'session') {
        if (!sessionPrompt.trim()) {
          reportError(english ? 'Enter a prompt to start the session.' : '会话模式需要填写提示词', t.runStartFailed);
          return;
        }
        if (!selectedModel) {
          reportError(sessionModelPlaceholder, t.runStartFailed);
          return;
        }
        if (
          sessionReviewerEnabled &&
          hasReviewerModel &&
          (!reviewerModel || (thinkingMode && !reviewerThinkingMode))
        ) {
          reportError(t.reviewerSelectionUnavailable, t.runStartFailed);
          return;
        }
        const parsedMaxIterations = Number.parseInt(sessionMaxIterations, 10);
        const budget = sessionOptions.reviewer_thinking_budget_tokens;
        if (
          sessionReviewerEnabled &&
          reviewerThinkingMode === 'enabled' &&
          budget !== undefined &&
          (!Number.isInteger(budget) || budget < 1024)
        ) {
          reportError(t.reviewerThinkingBudgetInvalid, t.runStartFailed);
          return;
        }
        if (showReview) return showReview();
        submitted = true;
        created = await create({
          workflowId: '',
          ...(isolated ? { evidence: { input: reviewedInput } } : {}),
          workspacePath: workspace.root,
          workspaceId: workspace.id,
          runtime,
          prompt: sessionPrompt,
          sessionRuntime,
          model: selectedModel.model,
          providerIndex: selectedModel.providerIndex,
          ...(sessionSystemPrompt.trim() ? { systemPrompt: sessionSystemPrompt.trim() } : {}),
          ...(Number.isInteger(parsedMaxIterations) && parsedMaxIterations >= 1
            ? { maxIterations: parsedMaxIterations }
            : {}),
          reviewerEnabled: sessionReviewerEnabled,
          sessionOptions: {
            cli_wrapper: supportsCpx(sessionRuntime) ? sessionOptions.cli_wrapper : undefined,
            evaluator: sessionOptions.evaluator,
            ...(sessionReviewerEnabled && {
              reviewer_model: reviewerModel?.model,
              reviewer_provider_index: reviewerModel?.providerIndex,
              reviewer_task_goal: sessionOptions.reviewer_task_goal?.trim() || undefined,
              reviewer_thinking_mode: reviewerThinkingMode,
              reviewer_thinking_budget_tokens: reviewerThinkingMode === 'enabled' ? budget : undefined,
            }),
          },
        });
      } else {
        if (showReview) return showReview();
        if (!isolated && relativeProgram) await saveFile(relativeProgram);
        submitted = true;
        created = await create({
          workflowId: relativeProgram,
          programPath: remote ? relativeProgram : programPath,
          format: GRAPH_WORKFLOW_FORMAT,
          ...(isolated ? { evidence: { input: reviewedInput } } : {}),
          workspacePath: workspace.root,
          workspaceId: workspace.id,
          content: contents[relativeProgram],
          runtime,
          label: runLabel.trim() || programPath.split('/').pop(),
          ...(Object.keys(params).length > 0 ? { params } : {}),
          ...(Number.isInteger(parsedMaxParallel) && parsedMaxParallel >= 1
            ? { maxParallel: parsedMaxParallel }
            : {}),
        });
      }
    } catch (error) {
      if (scope === generation.current) {
        const message = errorMessage(error);
        if (isolated && message.includes(EVIDENCE_DIRTY_WORKSPACE)) reportIsolationConflict('uncommitted');
        else if (remote && submitted && message.includes('AXCOR_RUN_UNCERTAIN')) {
          setReviewRuns(true);
          reportError(remoteCopy.checkRuns, t.runStartFailed);
          await refreshRuns().catch(() => {});
        } else reportError(message, t.runStartFailed);
      }
      return;
    } finally {
      runInFlight.current = false;
      setStartingRun(false);
    }
    if (scope !== generation.current) return;
    setReplay(undefined);
    setExclusiveRun(true);
    runReadId.current++;
    setRunRead('ready');
    setRuns(previous => [created, ...previous.filter(run => run.id !== created.id)]);
    setEventsByRun(previous => ({ ...previous, [created.id]: [] }));
    setExperimentsFullWidth(false);
    setActiveNavigation('runs');
    openContentTab({ kind: 'run', resource: created.id });
    setLayout(previous => (previous.sidebarVisible ? previous : toggleWorkbenchPart(previous, 'sidebar')));
  };
  const refreshRunAfterAction = async (id: string, scope: number): Promise<void> => {
    // The event subscription can still refresh the run if this read fails.
    if (scope !== generation.current) return;
    const latest = await client.getRun(id).catch(() => undefined);
    if (latest && scope === generation.current)
      setRuns(previous => previous.map(item => (item.id === latest.id ? latest : item)));
  };
  const openInsightForRun = async (run: Run): Promise<void> => {
    if (disconnected || openingInsight || changingWorkspace.current) return;
    const scope = generation.current;
    setOpeningInsight(true);
    try {
      let sessionId = run.id;
      if (run.runtimeId !== 'session') {
        const sessions = await window.executionBackend.getRunSessions(run.id);
        if (scope !== generation.current) return;
        const target = sessions.find(session => session.role === 'executor') ?? sessions[0];
        if (!target) {
          reportError(t.noObservableSessions);
          return;
        }
        sessionId = target.session_id;
      }
      const result = await window.executionBackend.importToInsight(sessionId);
      if (scope !== generation.current) return;
      if (!result.ok) {
        reportError(result.error ?? t.insightLoadFailed);
        return;
      }
      const directPath = result.insightUrl?.replace(/^\/insight(?=\/)/, '');
      const targetPath =
        directPath && /^\/(run|session)\//.test(directPath)
          ? directPath
          : '/session/' + encodeURIComponent(result.sessionId ?? sessionId);
      const targetUrl = new URL(targetPath, window.location.href);
      targetUrl.searchParams.set('tab', 'turns');
      setInsightPath(targetUrl.pathname + targetUrl.search + targetUrl.hash);
      openContentTab(insightTab);
    } catch (error) {
      if (scope === generation.current) reportError(error);
    } finally {
      setOpeningInsight(false);
    }
  };

  const reviewRunList = async (): Promise<void> => {
    await refreshRuns();
    setReviewRuns(false);
  };
  const experimentView = experimentsFullWidth && !!activeTab;
  const showSidebar = layout.sidebarVisible && !insightFromRail && !experimentView;
  useEffect(() => {
    if (!showSidebar || activeNavigation !== 'versions') {
      requestChanges(0);
      setVersionSection('changes');
    }
  }, [showSidebar, activeNavigation]);
  const activeRail = settingsOpen
    ? 'settings'
    : insightFromRail
      ? 'insight'
      : experimentView
        ? 'experiments'
        : showSidebar
          ? activeNavigation
          : undefined;
  const sidebarEntry = navigationSchema.find(entry => entry.id === activeNavigation);
  const showFileHint = showSidebar && activeNavigation === 'workbench' && currentPage === 'home';
  const gitPanel = showSidebar && activeNavigation === 'versions';
  const gitPage = gitPanel && workspace?.kind === 'local' && versionSection === 'changes';
  const showPanel = showSidebar && activeNavigation !== 'runs';
  const [choosingRemote, setChoosingRemote] = useState(false);
  const workspaceMenu = useRef<HTMLDivElement>(null);
  const [previousLocal, setPreviousLocal] = useState<string>();
  useEffect(() => {
    let active = true;
    setPreviousLocal(undefined);
    if (workspace?.kind === 'local') {
      void window.startup
        .previousLocal()
        .then(root => {
          if (active) setPreviousLocal(root);
        })
        .catch(reportError);
    }
    return () => {
      active = false;
    };
  }, [workspace, reportError]);
  const switchWorkspace = async (destination: 'folder' | 'startup' | 'previous', root?: string) => {
    workspaceMenu.current?.hidePopover();
    if (hasDrafts) {
      reportError(
        english
          ? 'Save or discard file changes before switching workspaces.'
          : '请先保存或放弃文件修改，再切换工作区。',
      );
      return;
    }
    if (
      changingWorkspace.current ||
      savingFiles.current.size ||
      runInFlight.current ||
      chat.status === 'working' ||
      chat.review
    ) {
      reportError(
        english ? 'Finish the current operation before switching workspaces.' : '请先完成当前操作，再切换工作区。',
      );
      return;
    }
    if (destination === 'folder' && workspace?.kind === 'ssh' && !root) {
      setChoosingRemote(true);
      return;
    }
    changingWorkspace.current = true;
    try {
      await window.startup.switchWorkspace(
        destination === 'folder' ? (root ? 'remote' : 'local') : destination,
        root,
      );
    } catch (error) {
      reportError(error);
    } finally {
      changingWorkspace.current = false;
    }
  };
  const project = workspace?.root.split(/[\\/]/).filter(Boolean).at(-1) ?? t.workspace;
  const yamlFiles = tree
    .filter(entry => entry.type === 'file' && /\.ya?ml$/i.test(entry.path))
    .map(entry => entry.path);
  const showFiles = () => {
    setLanding('home');
    setActiveNavigation('workbench');
    setExperimentsFullWidth(false);
    setInsightFromRail(false);
    setLayout(previous => ({ ...previous, sidebarVisible: true }));
  };
  const visit = (page: Landing) => {
    setLanding(page);
    setActiveTabKey(undefined);
    setExperimentsFullWidth(false);
    setInsightFromRail(false);
    setActiveNavigation('runs');
    setLayout(previous => ({ ...previous, sidebarVisible: true }));
  };
  const reloadRuns = () => void refreshRuns().catch(reportError);
  const showHistory = () => {
    visit('history');
    reloadRuns();
  };
  const inspect = (run: Run) => {
    if (currentPage) runOrigins.current.set(run.id, currentPage);
    openContentTab({ kind: 'run', resource: run.id });
  };
  const configure = (mode: RuntimeId, path?: string) => {
    setRuntime(mode);
    setExclusiveRun(true);
    setReplay(undefined);
    if (path) setRunProgramPath(remote || !workspace ? path : workspace.root + '/' + path);
    openConfig();
  };
  const createWorkflow = async (path: string, content: string, copyFrom?: string) => {
    if (!workspace || disconnected || changingWorkspace.current) throw new Error(t.noWorkspace);
    const scope = generation.current;
    if (copyFrom) content = contents[copyFrom] ?? (await window.workbench.readFile(workspace.id, copyFrom)).content;
    if (scope !== generation.current) return;
    if (isFileDirty(path))
      throw new Error(english ? 'A draft already exists for this file.' : '同名文件已有未保存的草稿。');
    const result = await window.workbench.createWorkflowFile(workspace.id, path, content).catch(error => {
      if (errorMessage(error).includes('File already exists'))
        throw new Error(english ? 'File already exists. Choose another name.' : '文件已存在，请换一个名称。');
      throw error;
    });
    if (scope !== generation.current) return;
    versions.current[path] = result.version;
    setContents(previous => ({ ...previous, [path]: result.content }));
    setSavedContents(previous => ({ ...previous, [path]: result.content }));
    showFiles();
    openContentTab({ kind: 'file', resource: path });
    void refreshRemoteDirectories(workspace, scope, [...new Set(['', parentDirectory(path)])]).catch(reportError);
  };
  const experimentScore = async (runId: string, runCreatedAt: string, update: boolean, experimentId: string) => {
    if (!workspace) return;

    const scope = generation.current;
    const imported = await window.executionBackend.importWorkflow(workspace.id, runId, runCreatedAt, () => {});
    if (scope !== generation.current || changingWorkspace.current) return;
    if (!imported.complete) throw new Error(t.workflowScore.incompleteHelp);
    if (update) {
      await window.executionBackend.updateExperimentScore(workspace.id, runId, runCreatedAt, experimentId);
      if (scope === generation.current && !changingWorkspace.current) await refreshSnapshots();
    } else {
      setInsightPath('/run/' + encodeURIComponent(runId) + '?tab=score');
      openContentTab(insightTab);
    }
  };
  const openLocalExperiment = (record: LocalExperiment, artifacts = false) => {
    if (!workspace) return;
    openContentTab({
      kind: 'localExperiment',
      artifacts,
      workspaceId: workspace.id,
      resource: JSON.stringify([workspace.id, record.linkedSource, record.experimentId]),
      record,
      returnTo: activeTabKey,
    });
  };
  const openTeamExperiment = (remote: string, record: SharedExperiment) => {
    if (!workspace) return;
    openContentTab({
      kind: 'experiment',
      resource: JSON.stringify([workspace.id, remote, record.report.id, record.tip]),
      workspaceId: workspace.id,
      remote,
      record,
      returnTo: activeTabKey,
    });
  };
  const runActions: ComparisonActions['runActions'] = entry => {
    if ('remote' in entry)
      return {
        score: entry.record.report.scoreSnapshot
          ? async () => {
              const scope = generation.current;
              const result = await window.executionBackend.openExperimentInsight(
                entry.remote,
                entry.record.report.id,
                entry.record.tip,
                'score',
              );
              if (scope !== generation.current || changingWorkspace.current) return;
              setInsightPath(scorePath(result, entry.record.report.runId, t.experimentInsight));
              openContentTab(insightTab);
            }
          : undefined,
      };
    if (entry.local.linkedSource) return {};
    const { runId, runCreatedAt } = entry.local;
    const original = runs.find(run => run.id === runId && run.createdAt === runCreatedAt);
    return {
      run: original ? () => openContentTab({ kind: 'run', resource: runId }) : undefined,
      score:
        original?.graphRun && !disconnected
          ? () => experimentScore(runId, runCreatedAt, false, entry.local.experimentId)
          : undefined,
    };
  };
  const openEntry = (entry: CatalogEntry) => {
    if ('local' in entry) openLocalExperiment(entry.local);
    else openTeamExperiment(entry.remote, entry.record);
  };
  const deleted = (id: string) => {
    setContentTabs(previous =>
      previous.filter(tab => {
        if (tab.kind === 'localExperiment') return tab.record.experimentId !== id;
        if (tab.kind === 'compare')
          return !tab.entries.some(item => 'local' in item && item.local.experimentId === id);
        return true;
      }),
    );
    setScoreRevision(n => n + 1);
  };
  const sidebarViews: SidebarViews = {
    workbench: {
      actions: remote && !disconnected && (
        <SidebarAction
          label={remoteCopy.sync}
          icon={'\ueb37'}
          onClick={() => {
            queueFileSync.current?.(workspace.id, { tree: true, paths: null });
          }}
        />
      ),
      body: (
        <WorkspaceExplorer
          key={workspace?.id}
          hasWorkspace={Boolean(workspace)}
          workspacePath={remote ? undefined : workspace?.root}
          tree={tree}
          activeFile={file}
          onSelect={selectFile}
          rename={
            pendingFileAction && pendingFileAction.kind !== 'delete'
              ? {
                  file: pendingFileAction.entry.path,
                  create: pendingFileAction.kind === 'create' ? pendingFileAction.entry.type : undefined,
                  label: pendingFileAction.entry.type === 'dir' ? t.folderNameInput : t.fileNameInput,
                  onError: reportError,
                  onRename: async name => {
                    const { entry, kind } = pendingFileAction;
                    if (kind === 'rename') return mutateWorkspaceEntry(entry, { kind, name });
                    if (name.includes('/') || name.includes('\\')) throw new Error(t.invalidEntryName);
                    const path = entry.path ? entry.path + '/' + name : name;
                    await mutateWorkspaceEntry({ ...entry, path }, { kind: 'create' });
                  },
                  onDismiss: dismissFileAction,
                }
              : undefined
          }
          onEntryMenu={async (entry, position) => {
            if (!workspace) return;
            const folder = entry.type === 'dir';
            try {
              const action = await window.workbench.showEntryMenu(workspace.id, entry.path, position, {
                newFile: t.newFile,
                newFolder: t.newFolder,
                open: folder ? undefined : t.openFile,
                copyPath: t.copyPath,
                copyRelativePath: t.copyRelativePath,
                rename: t.renameFile,
                delete: folder ? t.deleteFolder : t.deleteFile,
              });
              if (action && currentWorkspace.current?.id === workspace.id) {
                if (action === 'open') await selectFile(entry.path);
                else if (action === 'newFile' || action === 'newFolder') {
                  if (folder && entry.path) expandWorkspaceDirectory(entry.path);
                  setPendingFileAction({
                    kind: 'create',
                    entry: {
                      path: folder ? entry.path : parentDirectory(entry.path),
                      type: action === 'newFile' ? 'file' : 'dir',
                    },
                  });
                } else if (action === 'rename' && !folder && isFileDirty(entry.path))
                  reportError(t.saveBeforeFileAction);
                else setPendingFileAction({ kind: action, entry });
              }
            } catch (error) {
              reportError(error);
            }
          }}
          messages={t}
          onExpand={expandWorkspaceDirectory}
        />
      ),
    },
    versions: {
      body: (
        <WorkspaceVersionsPanel
          key={workspace?.id}
          workspace={workspace}
          initialized={async () => {
            const next = await window.workbench.getWorkspace();
            if (next && currentWorkspace.current === workspace) {
              currentWorkspace.current = next;
              setWorkspace(next);
            }
          }}
          checkingOut={checkingOut}
          section={versionSection}
          setSection={setVersionSection}
          changesRequest={changesRequest}
          openFile={path => {
            showFiles();
            void selectFile(path);
          }}
          messages={t.versionPage}
          experimentMessages={t}
          openVersion={version => {
            openContentTab({
              kind: 'version',
              resource: JSON.stringify([version.kind, version.label, version.commit]),
              version,
              returnTo: activeTabKey,
            });
          }}
          openExperiment={openTeamExperiment}
          pull={(remote, branch, head) =>
            withSavedWorkspace(async target => {
              await window.workbench.pullWorkspaceBranch(target.id, remote, branch, head);
              const scope = generation.current;
              await refreshRemoteDirectories(target, scope, [...workspaceDirectories.current.keys()]);
              if (scope !== generation.current) return;
              await Promise.all(
                Object.keys(contents).map(async path => {
                  try {
                    await readFile(target, path, scope, true);
                  } catch (error) {
                    if (scope !== generation.current) return;
                    if (!errorMessage(error).includes('ENOENT')) reportError(error);
                    delete versions.current[path];
                    setContents(previous => {
                      const next = { ...previous };
                      delete next[path];
                      return next;
                    });
                    setSavedContents(previous => {
                      const next = { ...previous };
                      delete next[path];
                      return next;
                    });
                    setContentTabs(previous => previous.filter(tab => tab.kind !== 'file' || tab.resource !== path));
                    if (file === path) {
                      setFile('');
                      if (activeTab?.kind === 'file') setActiveTabKey(undefined);
                    }
                  }
                }),
              );
            })
          }
          checkout={checkoutToEditor}
          applyChange={(change, prefix) =>
            withSavedWorkspace(async target => {
              await window.workbench.applyGitChange(target.id, change);
              const path = change.path.slice(prefix?.length ?? 0);
              if (change.discard && Object.hasOwn(contents, path))
                await readFile(target, path, generation.current, true);
            })
          }
          stage={() => withSavedWorkspace(target => window.workbench.stageWorkspaceChanges(target.id))}
          commit={(message, branch, tag, snapshot) =>
            withSavedWorkspace(target =>
              window.workbench.commitWorkspaceVersion(target.id, message, branch, tag, snapshot),
            )
          }
        />
      ),
    },
  };
  const configureAgent = () => {
    setAgentSettings(true);
    setSettingsOpen(true);
  };
  const workbench = (
    <main
      className="app-shell"
      data-theme={selectedTheme.id}
      data-wide-nav={wideNav}
      data-agent={agentOpen}
      style={
        {
          '--ui-ratio': typography.interfaceSize / defaultTypography.interfaceSize,
          '--git-width': gitWidth + 'px',
        } as React.CSSProperties
      }
      onKeyDownCapture={event => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's')
          return;
        event.preventDefault();
        if (
          activeTab?.kind !== 'file' ||
          !(event.target instanceof Element && event.target.closest('.editor-pane')) ||
          settingsOpen ||
          pendingClosePath ||
          pendingFileAction ||
          event.repeat ||
          savingFiles.current.has(file)
        )
          return;
        void save(file);
      }}
    >
      {choosingRemote && workspace?.kind === 'ssh' && (
        <RemoteFolderDialog
          config={workspace.config}
          english={english}
          close={() => setChoosingRemote(false)}
          select={root => switchWorkspace('folder', root)}
        />
      )}
      <header className="topbar">
        <div className="topbar-navigation">
          <img src={new URL('./axcor.png', import.meta.url).href} alt="" />
          <strong>Axcor Studio</strong>
          <button
            type="button"
            title={workspace?.root}
            aria-controls="workspace-menu"
            {...{ popovertarget: 'workspace-menu' }}
          >
            <span>{project}</span>
            <CaretDown />
          </button>
        </div>
        <div id="workspace-menu" ref={workspaceMenu} {...{ popover: 'auto' }}>
          <strong>{english ? 'Current workspace' : '当前工作区'}</strong>
          <p>
            {workspace?.kind === 'ssh' ? remoteWorkspaceLabel(workspace.config, workspace.root) : workspace?.root}
          </p>
          {previousLocal && (
            <button type="button" title={previousLocal} onClick={() => void switchWorkspace('previous')}>
              {english ? 'Back to workspace' : '返回工作区'} ·{' '}
              {previousLocal.split(/[\\/]/).filter(Boolean).at(-1) || previousLocal}
            </button>
          )}
          <button type="button" onClick={() => void switchWorkspace('folder')}>
            {english ? 'Open another folder…' : '切换文件夹…'}
          </button>
          <button type="button" onClick={() => void switchWorkspace('startup')}>
            {english ? 'Back to startup' : '返回启动页'}
          </button>
        </div>
        <MagicBar
          key={workspace?.id}
          input={magicBar}
          placeholder={t.magicBar}
          locale={locale}
          hasWorkspace={!!workspace}
          busy={chat.status === 'working' || chat.collaboration.busy}
          waiting={!!chat.review || !!chat.collaboration.review}
          local={chat.collaboration.accepts}
          open={() => setAgentOpen(true)}
          configure={configureAgent}
          report={reportError}
          send={chat.send}
        />
        <div className="topbar-actions">
          <button
            type="button"
            className="theme-switch"
            role="switch"
            aria-checked={selectedTheme.colorScheme === 'dark'}
            aria-label={english ? 'Dark mode' : '深色模式'}
            title={english ? 'Toggle color scheme' : '切换深浅模式'}
            onClick={() => setTheme(selectedTheme.colorScheme === 'dark' ? 'axcor-light' : 'axcor-dark')}
          >
            <span aria-hidden="true">{selectedTheme.colorScheme === 'dark' ? <Moon /> : <Sun />}</span>
          </button>
          <button
            className="agent-toggle"
            aria-label={t.agent}
            aria-pressed={agentOpen}
            aria-keyshortcuts="Control+L Meta+L"
            data-pending={inbox.pending || undefined}
            data-unread={inbox.unread || undefined}
            title={
              inbox.pending
                ? (english ? 'Pending requests · ' : '协作待办 · ') + inbox.pending
                : inbox.unread
                  ? english
                    ? 'New collaboration result'
                    : '有新的协作结果'
                  : 'Agent (⌘ / Ctrl + L)'
            }
            onClick={() => setAgentOpen(open => !open)}
          >
            <Sparkle aria-hidden="true" /> Agent
          </button>
        </div>
      </header>
      {disconnected && (
        <div className="workspace-remote-actions" role="status">
          <strong>{remoteCopy.disconnected}</strong>
          <button
            type="button"
            className="primary-button"
            disabled={reconnecting}
            onClick={() => reconnectAction.current()}
          >
            {reconnecting ? (english ? 'Reconnecting…' : '正在重新连接…') : remoteCopy.reconnect}
          </button>
        </div>
      )}
      <div
        className="left-workbench"
        data-git-page={gitPage}
        data-sidebar-open={showSidebar}
        style={
          showPanel
            ? { gridTemplateColumns: `var(--rail-width) ${gitPanel ? 'var(--git-width)' : explorerWidth + 'px'} 4px` }
            : undefined
        }
      >
        <NavigationRail
          active={activeRail}
          onSelect={navigate}
          messages={t}
          english={english}
          configuring={configuring}
          home={currentPage === 'home' && activeNavigation === 'runs'}
          workflows={!gitPage && currentPage === 'library'}
          historyOpen={!gitPage && currentPage === 'history'}
          readState={runRead}
          openHome={() => visit('home')}
          openWorkflows={() => visit('library')}
          showAll={showHistory}
          runs={displayRuns}
          selectedRunId={activeTab?.kind === 'run' ? activeTab.resource : undefined}
          selectRun={id => openContentTab({ kind: 'run', resource: id })}
          expanded={wideNav}
          showRecent={wideNav && showSidebar && activeNavigation === 'runs'}
          toggle={() => setWideNav(previous => !previous)}
        />

        {showPanel && sidebarEntry?.kind === 'sidebar' && sidebarEntry.id !== 'runs' && (
          <SidebarFrame
            title={t[sidebarEntry.title]}
            actions={sidebarViews[sidebarEntry.id].actions}
            layout={'layout' in sidebarEntry ? sidebarEntry.layout : undefined}
          >
            {sidebarViews[sidebarEntry.id].body}
          </SidebarFrame>
        )}
        {showPanel && !gitPage && (
          <ResizeHandle
            direction="horizontal"
            onResize={delta => {
              if (gitPanel) setGitWidth(Math.max(260, Math.min(360, gitWidth + delta)));
              else setExplorerWidth(Math.max(180, Math.min(360, explorerWidth + delta)));
            }}
          />
        )}
      </div>
      <section className="app-content" aria-label={t.workbench}>
        {reviewRuns && (
          <button type="button" onClick={() => void reviewRunList().catch(reportError)}>
            {remoteCopy.reviewRuns}
          </button>
        )}
        {contentTabs.length > 0 && (
          <div className="content-tabs" role="tablist" aria-label={t.openTabs}>
            {contentTabs.map(tab => {
              const key = tabKey(tab);
              const run = tab.kind === 'run' ? displayRuns.find(item => item.id === tab.resource) : undefined;
              const label =
                tab.kind === 'catalog'
                  ? english
                    ? 'Experiment list'
                    : '实验列表'
                  : tab.kind === 'compare'
                    ? t.comparison.title
                    : tab.kind === 'file'
                      ? fileName(tab.resource)
                      : tab.kind === 'run'
                        ? (run?.workflowId ?? tab.resource)
                        : tab.kind === 'version'
                          ? tab.version.label
                          : tab.kind === 'experiment'
                            ? experimentTabTitle(tab.record, t)
                            : tab.kind === 'localExperiment'
                              ? (tab.record.executionEnvironment ? t.catalog.remote : t.catalog.personal) +
                                ' · ' +
                                tab.record.runId.slice(0, 12)
                              : tab.kind === 'config'
                                ? t.runConfig
                                : t.insight;
              const title =
                tab.kind === 'file'
                  ? tab.resource
                  : run && run.runtimeId !== 'session'
                    ? `${label} · ${run.id}`
                    : label;
              const selected = key === activeTabKey;
              const dirty = tab.kind === 'file' && isFileDirty(tab.resource);
              return (
                <div className={'content-tab' + (selected ? ' active' : '')} key={key}>
                  <button
                    className="content-tab-label"
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-description={dirty ? t.unsavedChanges : undefined}
                    title={title}
                    onClick={() => activateTab(tab)}
                  >
                    {tab.kind === 'config' ? (
                      <SlidersHorizontal />
                    ) : tab.kind === 'run' ? (
                      <PlayCircle />
                    ) : tab.kind === 'insight' ? (
                      <ChartLine />
                    ) : (
                      <FileText />
                    )}
                    <span className="content-tab-name">{label}</span>
                  </button>
                  <button
                    type="button"
                    className="content-tab-close"
                    data-dirty={dirty || undefined}
                    aria-label={t.closeTab(label)}
                    onClick={() => requestCloseTab(tab)}
                  >
                    <span aria-hidden="true">
                      <X />
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <div className="content-panels">
          {workspace && showFileHint && (
            <section className="workspace-grid single-panel">
              <div className="empty-panel">
                <div className="workspace-empty-hint">
                  <span className="workspace-glyph" aria-hidden="true">
                    <FileText />
                  </span>
                  <p>{t.openFileHint}</p>
                </div>
              </div>
            </section>
          )}
          {workspace && (
            <WorkspaceStart
              key={'start:' + workspace.id}
              workspace={workspace}
              messages={t}
              english={english}
              page={showFileHint || currentPage === 'history' ? undefined : currentPage}
              focused={activeTab?.kind === 'file' ? file : undefined}
              style={homeStyle}
              isDirty={isFileDirty}
              chat={chat}
              openAgent={() => setAgentOpen(true)}
              library={() => visit('library')}
              history={showHistory}
              configure={path => configure('workflow', path)}
              create={createWorkflow}
              edit={path => {
                showFiles();
                void selectFile(path);
              }}
              runs={displayRuns}
              inspect={inspect}
            />
          )}
          <RunHistory
            key={'history:' + workspace?.id}
            workspaceId={workspace?.id}
            active={currentPage === 'history'}
            state={runRead}
            english={english}
            messages={t}
            refresh={reloadRuns}
            runs={displayRuns}
            inspect={inspect}
            configure={configure}
          />
          {configuring && (
            <RunConfiguration
              key={replay?.origin.id}
              workspacePath={workspace?.root ?? ''}
              workflowFiles={yamlFiles}
              english={english}
              onProviders={() => {
                setProviderSettings(true);
                setSettingsOpen(true);
              }}
              onBack={
                contentTabs.some(tab => tabKey(tab) === activeTab.returnTo)
                  ? () => closeContentTab(activeTab)
                  : undefined
              }
              onOpenFile={path => {
                const root = (workspace?.root ?? '') + '/';
                void selectFile(path.startsWith(root) ? path.slice(root.length) : path);
              }}
              replaySource={replay?.origin.name}
              inputSnapshot={reviewedInput}
              isolationRef={isolationRef}
              isolationWarning={
                exclusiveRun ? (hasDrafts ? t.evidence.unsaved : gitWarning && gitWarnings[gitWarning]) : undefined
              }
              needsCommit={
                exclusiveRun && !hasDrafts && (gitWarning === 'noRepository' || gitWarning === 'noCurrentCommit')
              }
              openChanges={openChanges}
              onRun={startRun}
              runDisabled={!workspace || disconnected || startingRun || reviewRuns || checkingOut || loadingSelection}
              evidenceConfig={
                workspace
                  ? {
                      enabled: exclusiveRun,
                      setEnabled: setExclusiveRun,
                      pending: startingRun,
                      labels: t.evidence,
                    }
                  : undefined
              }
              runtime={runtime}
              onRuntimeChange={mode => {
                setRuntime(mode);
                saveWorkbenchState('workbench.preferredRuntime', mode);
              }}
              runLabel={runLabel}
              onRunLabelChange={setRunLabel}
              runProgramPath={runProgramPath}
              defaultProgramPath={defaultProgramPath}
              onRunProgramPathChange={setRunProgramPath}
              variables={variables}
              graphVariables={graphVariables}
              onGraphVariablesChange={setGraphVariables}
              graphOptions={graphOptions}
              onGraphOptionsChange={changeGraphOptions}
              maxParallel={maxParallel}
              onMaxParallelChange={setMaxParallel}
              runPrompt={runPrompt}
              onRunPromptChange={setRunPrompt}
              sessionPrompt={sessionPrompt}
              onSessionPromptChange={prompt => editSession({ prompt })}
              sessionRuntime={sessionRuntime}
              onSessionRuntimeChange={changeSessionRuntime}
              sessionModel={selectedModel?.model ?? ''}
              sessionModels={sessionModelOptions}
              sessionModelPlaceholder={sessionModelPlaceholder}
              onSessionModelChange={
                runtime === 'workflow'
                  ? model => setGraphModel(sessionModelOptions.find(option => option.model === model))
                  : model => editSession({ model })
              }
              sessionSystemPrompt={sessionSystemPrompt}
              onSessionSystemPromptChange={systemPrompt => editSession({ systemPrompt })}
              sessionMaxIterations={sessionMaxIterations}
              onSessionMaxIterationsChange={maxIterations => editSession({ maxIterations })}
              sessionReviewerEnabled={sessionReviewerEnabled}
              onSessionReviewerEnabledChange={reviewerEnabled => editSession({ reviewerEnabled })}
              handoffThreshold={defaults.handoffThreshold}
              hasSessionFile={defaults.hasSessionFile}
              sessionOptions={sessionOptions}
              onSessionOptionsChange={editSession}
              reviewerModels={reviewerModels}
              reviewerModel={reviewerModel}
              reviewerThinkingMode={reviewerThinkingMode}
              messages={t}
            >
              {replay && (
                <div className="replay-notice">
                  <strong>
                    {english ? 'Based on' : '来源实验'} · {replay.origin.name}
                  </strong>
                  <p>{replay.commit?.slice(0, 12) ?? (english ? 'Current version' : '当前版本')}</p>
                  {replay.missing && (
                    <p>
                      {english
                        ? 'Check runtime and model. Re-enter prompts and variables.'
                        : '请核对运行时和模型，补填缺失的提示词、变量与高级参数。'}
                    </p>
                  )}
                  <button type="button" className="secondary-button" onClick={() => setReplay(undefined)}>
                    {english ? 'Detach source' : '解除来源关联'}
                  </button>
                </div>
              )}
            </RunConfiguration>
          )}
          {contentTabs.some(tab => tab.kind === 'catalog') && (
            <section
              role="tabpanel"
              className="version-detail-pane"
              hidden={activeTab?.kind !== 'catalog'}
              aria-label={t.experiments}
            >
              <ExperimentCatalog
                onConfigureIsolated={() => {
                  setExclusiveRun(true);
                  configure('workflow');
                }}
                runActions={runActions}
                onDeleted={deleted}
                active={activeTab?.kind === 'catalog'}
                onCompare={entries =>
                  openContentTab({
                    kind: 'compare',
                    resource: JSON.stringify(
                      entries.map(entry =>
                        'local' in entry
                          ? [entry.local.linkedSource, entry.local.experimentId]
                          : [entry.remote, entry.record.tip],
                      ),
                    ),
                    entries,
                    returnTo: tabKey(catalogTab),
                  })
                }
                scoreRevision={scoreRevision}
                key={workspace?.id}
                workspace={workspace}
                messages={t}
                open={openEntry}
              />
            </section>
          )}
          {workspace &&
            contentTabs.map(
              tab =>
                tab.kind === 'compare' && (
                  <section
                    key={tabKey(tab)}
                    hidden={activeTabKey !== tabKey(tab)}
                    role="tabpanel"
                    className="version-detail-pane"
                    aria-label={t.comparison.title}
                  >
                    <ExperimentComparison
                      entries={tab.entries}
                      workspace={workspace}
                      open={openEntry}
                      messages={t}
                      runActions={runActions}
                      close={() => closeContentTab(tab)}
                    />
                  </section>
                ),
            )}
          {file && (
            <section
              hidden={activeTab?.kind !== 'file'}
              className="workspace-grid"
              role="tabpanel"
              aria-label={fileName(file)}
            >
              <EditorPanes
                applyDraft={applyDraft}
                activeFile={file}
                openFiles={contentTabs.filter(tab => tab.kind === 'file').map(tab => tab.resource)}
                contents={contents}
                onChange={updateEditorContent}
                onActivate={path => activateTab({ kind: 'file', resource: path })}
                onConfigure={path => configure('workflow', path)}
                onSave={save}
                isDirty={isFileDirty}
                readOnly={checkingOut}
                splitDirection={splitDirection}
                onSplit={splitEditor}
                colorScheme={selectedTheme.colorScheme}
                tokens={selectedTheme.tokens}
                fontFamily={editorFont.family}
                fontSize={typography.editorSize}
                messages={t}
              />
            </section>
          )}
          {contentTabs
            .filter(tab => tab.kind === 'run')
            .map(tab => {
              const run = runs.find(item => item.id === tab.resource);
              if (!run) return null;
              const origin = runOrigins.current.get(run.id);
              return (
                <section
                  key={JSON.stringify([workspace?.id, tab.resource, run.createdAt, disconnected])}
                  hidden={activeTabKey !== tabKey(tab)}
                  className="single-panel"
                  role="tabpanel"
                  aria-label={run.workflowId}
                >
                  {origin && (
                    <button className="run-origin" onClick={() => visit(origin)}>
                      ←{' '}
                      {origin === 'home'
                        ? english
                          ? 'Back to home'
                          : '返回首页'
                        : origin === 'library'
                          ? english
                            ? 'Back to workflows'
                            : '返回工作流'
                          : english
                            ? 'Back to run history'
                            : '返回运行记录'}
                    </button>
                  )}
                  <RunDetail
                    runs={runs}
                    submittedPrompt={
                      workspaceId && run.runtimeId === 'session'
                        ? submittedSessionPrompt(workspaceId, run)
                        : undefined
                    }
                    insightReady={remote || !isTerminalRun(run) || checkedSessions[run.id] === run.createdAt}
                    onPlugins={() => {
                      setPluginSettings(true);
                      setSettingsOpen(true);
                    }}
                    settingsOpen={settingsOpen}
                    onDocument={
                      workspace && run.sessionDirectory === workspace.root ? path => void selectFile(path) : undefined
                    }
                    onOpenSession={openAgentRun}
                    onExperiment={openLocalExperiment}
                    active={activeTabKey === tabKey(tab)}
                    offline={disconnected}
                    openingInsight={openingInsight}
                    run={run}
                    events={eventsByRun[run.id] ?? []}
                    allowSave={!!workspace}
                    evidenceActive={workspace && !disconnected ? activeTabKey === tabKey(tab) : undefined}
                    onOpenScore={member => {
                      setInsightPath(
                        '/run/' +
                          encodeURIComponent(run.id) +
                          (member ? '?tab=turns&member=' + encodeURIComponent(member) : '?tab=score'),
                      );
                      openContentTab(insightTab);
                    }}
                    onEvaluate={
                      workspace && !disconnected
                        ? async (onProgress, refresh) => {
                            const isCurrent = () => currentWorkspace.current === workspace;
                            if (!isCurrent() || changingWorkspace.current) return;
                            try {
                              const imported = refresh
                                ? undefined
                                : await window.executionBackend.importWorkflow(
                                    workspace.id,
                                    run.id,
                                    run.createdAt,
                                    onProgress,
                                  );
                              if (!isCurrent() || changingWorkspace.current) return;
                              if (imported && !imported.complete) {
                                reportError(new Error(t.workflowScore.incompleteHelp));
                                return { members: imported.members };
                              }
                              onProgress({ stage: 'score' });
                              const score = await window.executionBackend.readWorkflowScore(
                                workspace.id,
                                run.id,
                                run.createdAt,
                              );
                              if (!isCurrent() || changingWorkspace.current) return;
                              await refreshSnapshots();
                              if (isCurrent() && !changingWorkspace.current)
                                return { score, members: imported?.members };
                            } catch (error) {
                              if (isCurrent()) reportError(error);
                            }
                          }
                        : undefined
                    }
                    onOpenInsight={disconnected ? undefined : () => openInsightForRun(run)}
                    onStop={async () => {
                      if (disconnected || changingWorkspace.current) return;
                      const scope = generation.current;
                      await client.stopRun(run.id);
                      await refreshRunAfterAction(run.id, scope);
                    }}
                    onSetPaused={async paused => {
                      if (changingWorkspace.current)
                        throw new Error(english ? 'Workspace is changing.' : '正在切换工作区。');
                      const scope = generation.current;
                      await client.setSessionPaused(run.id, paused);
                      await refreshRunAfterAction(run.id, scope);
                    }}
                    onSendReply={text => {
                      if (changingWorkspace.current)
                        return Promise.reject(new Error(english ? 'Workspace is changing.' : '正在切换工作区。'));
                      return client.sendSessionReply(run.id, text);
                    }}
                    messages={t}
                  />
                </section>
              );
            })}
          {contentTabs.map(tab => {
            if (tab.kind === 'version') {
              const { version } = tab;
              return (
                <section
                  key={tabKey(tab)}
                  hidden={activeTabKey !== tabKey(tab)}
                  className="version-detail-pane"
                  role="tabpanel"
                  aria-label={t.versionPage.versionDetails}
                >
                  <article className="version-detail">
                    <header className="version-detail-heading">
                      <div>
                        <span>{t.versionPage.versionDetails}</span>
                        <h2>{version.label}</h2>
                      </div>
                      {version.commit && (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => {
                            if (version.commit) void navigator.clipboard.writeText(version.commit).catch(reportError);
                          }}
                        >
                          {t.versionPage.copyCommit}
                        </button>
                      )}
                    </header>
                    <dl className="version-detail-metadata">
                      <dt>{t.versionPage.source}</dt>
                      <dd>{version.source}</dd>
                      {version.commit && (
                        <>
                          <dt>{t.versionPage.selectedCommit}</dt>
                          <dd>
                            <code>{version.commit}</code>
                          </dd>
                        </>
                      )}
                      {version.subject && version.subject !== version.label && (
                        <>
                          <dt>{t.versionPage.commitMessage}</dt>
                          <dd>{version.subject}</dd>
                        </>
                      )}
                    </dl>
                    {workspace?.kind === 'local' && version.commit && (
                      <GitCommitChanges
                        key={workspace.id + version.commit}
                        id={workspace.id}
                        commit={version.commit}
                        messages={t}
                      />
                    )}
                  </article>
                </section>
              );
            }
            if (tab.kind === 'localExperiment') {
              const { runId, runCreatedAt } = tab.record;
              const original = tab.record.linkedSource
                ? undefined
                : runs.find(run => run.id === runId && run.createdAt === runCreatedAt);
              return (
                <section
                  key={tabKey(tab)}
                  hidden={activeTabKey !== tabKey(tab)}
                  className="version-detail-pane"
                  role="tabpanel"
                  aria-label={tab.record.executionEnvironment ? t.catalog.remote : t.catalog.personal}
                >
                  <LocalExperimentDetails
                    replay={
                      tab.record.linkedSource || disconnected
                        ? undefined
                        : exact => configureReplay({ local: tab.record }, exact)
                    }
                    key={String(tab.artifacts)}
                    artifacts={tab.artifacts}
                    offline={disconnected || !!tab.record.linkedSource}
                    active={activeTabKey === tabKey(tab)}
                    scoreAction={
                      original?.graphRun && workspace && !disconnected
                        ? update => experimentScore(runId, runCreatedAt, update, tab.record.experimentId)
                        : undefined
                    }
                    workspaceId={tab.workspaceId}
                    onCheckout={checkoutExperiment}
                    messages={t}
                    record={tab.record}
                    openRun={original ? () => openContentTab({ kind: 'run', resource: runId }) : undefined}
                  />
                </section>
              );
            }
            if (tab.kind !== 'experiment') return null;
            return (
              <section
                key={tabKey(tab)}
                hidden={activeTabKey !== tabKey(tab)}
                className="version-detail-pane"
                role="tabpanel"
                aria-label={t.sharedExperiment.title}
              >
                <SharedExperimentDetails
                  replay={
                    disconnected
                      ? undefined
                      : exact => configureReplay({ remote: tab.remote, record: tab.record }, exact)
                  }
                  workspaceId={tab.workspaceId}
                  remote={tab.remote}
                  record={tab.record}
                  messages={t}
                  checkout={(id, tip) => checkoutToEditor('shared-experiment', id, tab.remote, tip)}
                  openInsight={path => {
                    setInsightPath(path);
                    openContentTab(insightTab);
                  }}
                  onUpdate={record => {
                    setContentTabs(previous =>
                      previous.map(item =>
                        item.kind === 'experiment' && tabKey(item) === tabKey(tab) ? { ...item, record } : item,
                      ),
                    );
                  }}
                />
              </section>
            );
          })}
          {activeTab?.kind === 'insight' && (
            <section ref={appContent} role="tabpanel" aria-label={t.insight} className="insight-pane">
              <span className="empty-icon">◉</span>
              <strong>{t.insight}</strong>
              <p>{disconnected ? remoteCopy.disconnected : t.insightHint}</p>
              {insightFailed && !disconnected && (
                <button type="button" onClick={() => setInsightFailed(false)}>
                  {remoteCopy.retryInsight}
                </button>
              )}
            </section>
          )}
          {activeTab?.kind === 'run' && !runs.some(run => run.id === activeTab.resource) && (
            <section className="single-panel">
              <div className="empty-panel">
                <button onClick={showHistory}>{english ? 'Back to run history' : '返回运行记录'}</button>
              </div>
            </section>
          )}
        </div>
      </section>
      {agentOpen && (
        <div className="agent-dock" style={{ width: agentWidth }}>
          <ResizeHandle
            direction="horizontal"
            onResize={delta => {
              const maxWidth = Math.min(566, window.innerWidth * 0.4);
              const startWidth = Math.min(maxWidth, agentWidth);
              setAgentWidth(Math.max(326, Math.min(maxWidth, startWidth - delta)));
            }}
          />
          <AgentSidebar
            inbox={inbox}
            demoPeer={collaborationDesktop ? chat.collaboration.recipient : undefined}
            chat={chat}
            close={() => setAgentOpen(false)}
            openChanges={openChanges}
            openConfig={() => (configuring ? setRuntime('workflow') : configure('workflow', editor))}
            openRun={openAgentRun}
            openRuns={showHistory}
            workspace={workspace}
            english={english}
            settingsOpen={settingsOpen}
            configure={configureAgent}
          />
        </div>
      )}
      <footer className="status-bar">
        <span className="status-live">
          <i aria-hidden="true" />
          {workspace?.kind === 'ssh'
            ? (disconnected ? remoteCopy.disconnected : 'SSH') +
              ' · ' +
              remoteWorkspaceLabel(workspace.config, workspace.root)
            : workspace
              ? (english ? 'Local' : '本地') + ' · ' + workspace.root
              : t.noWorkspace}
        </span>
        {file && activeTab?.kind === 'file' && (
          <>
            <span>{file}</span>
            <span>UTF-8</span>
            <span>LF</span>
            <span>{editorLanguage(file).label}</span>
          </>
        )}
      </footer>
      <dialog
        className="workbench-dialog"
        ref={saveChangesDialog}
        aria-labelledby="save-changes-title"
        aria-describedby="save-changes-message"
        onClose={() => setPendingClosePath(undefined)}
        onCancel={event => {
          if (savingBeforeClose) event.preventDefault();
        }}
      >
        <h2 id="save-changes-title">{t.saveChangesTitle(fileName(pendingClosePath ?? ''))}</h2>
        <p id="save-changes-message">{t.saveChangesMessage}</p>
        <div className="workbench-dialog-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={savingBeforeClose}
            onClick={() => saveChangesDialog.current?.close()}
          >
            {t.cancel}
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={savingBeforeClose}
            onClick={() => void finishFileClose(false)}
          >
            {t.dontSave}
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={savingBeforeClose}
            onClick={() => void finishFileClose(true)}
          >
            {t.save}
          </button>
        </div>
      </dialog>
      <WorkbenchErrorDialog
        error={workbenchError}
        defaultTitle={t.errorDialogTitle}
        closeLabel={t.errorDialogClose}
        onClose={() => {
          if (workbenchError?.action?.run === openChanges && workbenchError.title === t.evidence.isolationBlocked)
            isolationRef.current?.focus();
          dismissError();
        }}
      />
      {pendingFileAction?.kind === 'delete' && (
        <WorkspaceFileDialog
          file={pendingFileAction.entry.path}
          folder={pendingFileAction.entry.type === 'dir'}
          dirty={entryHasDraft(pendingFileAction.entry)}
          messages={t}
          onDismiss={dismissFileAction}
          onDelete={() => mutateWorkspaceEntry(pendingFileAction.entry, { kind: 'delete' })}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          homeStyle={homeStyle}
          onHomeStyleChange={setHomeStyle}
          initialPlugins={pluginSettings}
          initialAgent={agentSettings}
          initialProviders={providerSettings}
          theme={theme}
          typography={typography}
          locale={locale}
          onThemeChange={setTheme}
          onTypographyChange={setTypography}
          onLocaleChange={setLocale}
          onClose={() => {
            setSettingsOpen(false);
            setPluginSettings(false);
            setAgentSettings(false);
            setProviderSettings(false);
          }}
          messages={t}
        />
      )}
    </main>
  );
  return <WorkbenchErrorContext.Provider value={reportError}>{workbench}</WorkbenchErrorContext.Provider>;
}
