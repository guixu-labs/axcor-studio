import type { SharedExperiment } from './sharedExperiment';
import type { WorkspaceNode } from '../workspaceFiles';

export const DEFAULT_REMOTE_INSIGHT_PORT = 21025;

export interface RemoteWorkspaceConfig {
  host: string;
  root: string;
  controllerPort: number;
  sshPort?: number;
  authentication?: 'password';
  insightPort?: number;
  container?: { id: string; name: string };
}

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
}

export function remoteWorkspaceLabel(config: RemoteWorkspaceConfig, root = config.root): string {
  const container = config.container;
  const target = container ? config.host + ' / ' + (container.name || container.id.slice(0, 12)) : config.host;
  return target + ':' + root;
}

export interface SshHostEntry {
  alias: string;
  destination: string;
  port?: number;
}

export type Workspace =
  | { kind: 'local'; id: string; root: string }
  | {
      kind: 'ssh';
      id: string;
      root: string;
      config: RemoteWorkspaceConfig;
      connected: boolean;
      projectIdentity?: string;
    };

export interface WorkspaceFile {
  content: string;
  version?: string;
}

export interface WorkspaceFileChange {
  tree: boolean;
  paths: string[] | null;
}

export type WorkspaceVersionKind =
  | 'branch'
  | 'tag'
  | 'commit'
  | 'remote-branch'
  | 'remote-tag'
  | 'remote-commit'
  | 'shared-experiment'
  | 'local-experiment';

export interface FetchedProjectGitRef {
  kind: 'remote-branch' | 'remote-tag';
  name: string;
  commit: string;
}

export interface WorkspaceVersions {
  projectIdentity?: string;
  commit: string | null;
  branch?: string;
  refs: Array<{ kind: 'branch' | 'tag'; name: string; commit?: string }>;
  remotes?: Array<{ name: string; refs: FetchedProjectGitRef[] }>;
  commits: Array<{ commit: string; subject: string; committedAt?: string }>;
  workspacePrefix?: string;
  changes: Array<{ path: string; staged: boolean; unstaged: boolean; inWorkspace: boolean }>;
}

export interface WorkspaceCommitResult {
  tagError?: string;
}

export type WorkspaceEntry = Pick<WorkspaceNode, 'path' | 'type'>;

export type WorkspaceEntryAction = 'open' | 'rename' | 'delete';
export type WorkspaceEntryMutation = { kind: 'rename'; name: string } | { kind: 'delete' };

export interface WorkspaceEntryMenuLabels {
  open?: string;
  copyPath: string;
  copyRelativePath: string;
  rename: string;
  delete: string;
}

export interface WorkspaceBridge {
  experimentDiff(
    id: string,
    request: import('./experimentDiff').ExperimentDiffRequest,
  ): Promise<import('./experimentDiff').ExperimentDiffResult>;
  listSharedExperiments(
    id: string,
    remote: string,
  ): Promise<{ records: SharedExperiment[]; unreadable: { id: string; reason: string }[] }>;
  readSharedExperimentFile(
    id: string,
    remote: string,
    experiment: string,
    tip: string,
    file: string,
  ): Promise<string | undefined>;
  listVersions(id: string, identifyProject?: boolean): Promise<WorkspaceVersions | null>;
  initWorkspaceGit(id: string): Promise<void>;
  fetchWorkspaceVersions(id: string, remote: string): Promise<void>;
  pushWorkspaceVersion(id: string, remote: string, kind: 'branch' | 'tag', name: string): Promise<void>;
  checkoutVersion(
    id: string,
    kind: WorkspaceVersionKind,
    name: string,
    remote?: string,
    expectedCommit?: string,
  ): Promise<Workspace>;
  stageWorkspaceChanges(id: string): Promise<void>;
  commitWorkspaceVersion(id: string, message: string, branch?: string, tag?: string): Promise<WorkspaceCommitResult>;
  listSshHosts(): Promise<string[]>;
  listDockerContainers(target: { host: string; sshPort?: number }, password?: string): Promise<DockerContainer[]>;
  saveSshHost(entry: SshHostEntry): Promise<string>;
  reconnect(): Promise<Workspace>;
  getWorkspace(): Promise<Workspace | undefined>;
  listTree(id: string, directory?: string): Promise<WorkspaceNode[]>;
  listWorkflowFiles(id: string): Promise<string[]>;
  createWorkflowFile(id: string, file: string, content: string): Promise<WorkspaceFile>;
  showEntryMenu(
    id: string,
    file: string,
    position: { x: number; y: number },
    labels: WorkspaceEntryMenuLabels,
  ): Promise<WorkspaceEntryAction | null>;
  mutateEntry(id: string, entry: WorkspaceEntry, mutation: WorkspaceEntryMutation): Promise<void>;
  readFile(id: string, file: string): Promise<WorkspaceFile>;
  writeFile(id: string, file: string, content: string, version?: string): Promise<WorkspaceFile>;
  onDisconnected(listener: (id: string) => void): () => void;
  onFilesChanged(listener: (id: string, change: WorkspaceFileChange) => void): () => void;
}
