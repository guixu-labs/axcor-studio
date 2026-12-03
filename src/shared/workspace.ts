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
  | { kind: 'ssh'; id: string; root: string; config: RemoteWorkspaceConfig; connected: boolean };

export interface WorkspaceFile {
  content: string;
  version?: string;
}

export interface WorkspaceFileChange {
  tree: boolean;
  paths: string[] | null;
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
  listSshHosts(): Promise<string[]>;
  listDockerContainers(target: { host: string; sshPort?: number }, password?: string): Promise<DockerContainer[]>;
  saveSshHost(entry: SshHostEntry): Promise<string>;
  reconnect(): Promise<Workspace>;
  getWorkspace(): Promise<Workspace | undefined>;
  listTree(id: string, directory?: string): Promise<WorkspaceNode[]>;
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
