import type { DockerDirectory, RemoteWorkspaceConfig } from './workspace';

export type StartupService = 'execution' | 'insight';
export type StartupPhase = 'checking' | 'starting' | 'ready' | 'failed' | 'blocked';
export type StartupFailure = 'missing-command' | 'launch-error' | 'exited' | 'timeout' | 'unreachable' | 'occupied';
export type StartupState = Record<StartupService, { phase: StartupPhase; detail?: string; reason?: StartupFailure }>;
export type StartupChoice = { kind: 'local' } | { kind: 'ssh'; config: RemoteWorkspaceConfig };

export function initialStartupState(): StartupState {
  return { execution: { phase: 'checking' }, insight: { phase: 'checking' } };
}

export type RecentWorkspace =
  { kind: 'local'; root: string; label: string; name: string } | { kind: 'ssh'; config: RemoteWorkspaceConfig };

export interface StartupBridge {
  supportsSshPassword: boolean;
  close(): void;
  previousLocal(): Promise<string | undefined>;
  switchWorkspace(destination: 'local' | 'startup' | 'previous' | 'remote', root?: string): Promise<void>;
  browseRemote(path: string): Promise<DockerDirectory>;
  initialWorkspace(): Promise<string | RemoteWorkspaceConfig | undefined>;
  recentWorkspaces(): Promise<RecentWorkspace[]>;
  chooseLocal(recentRoot?: string): Promise<string | undefined>;
  chooseRemote(english: boolean): Promise<RemoteWorkspaceConfig | undefined>;
  submitRemote(config: RemoteWorkspaceConfig, password?: string): Promise<void>;
  resizeRemote(height: number): void;
  run(choice: StartupChoice, retry?: StartupService): Promise<StartupState>;
  onProgress(listener: (state: StartupState) => void): () => void;
  splashLoaded(): void;
  workbenchLoaded(error?: string): void;
  onWorkbenchFailed(listener: (message: string) => void): () => void;
}
