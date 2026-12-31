import type { WorkflowScore, ScoreSnapshot } from './workflowScore';
import type {
  ExperimentInsightDetails,
  ExperimentInsightOpenResult,
  ExperimentInsightUploadTarget,
  ExperimentShareConfirmation,
  ExperimentSharePreview,
  SharedExperiment,
} from './sharedExperiment';
import type { LocalExperiment, RunEvidence } from './runEvidence';
import type { CreateRunInput, ReviewerThinkingMode, Run, RunEvent } from './protocol';

export interface SessionCheckpoint {
  checkpoint_id: string;
  session_id: string;
  git_ref: string | null;
  trigger: string;
  iteration: number;
  agent_type: string;
  created_at: string;
  status: string;
}

export type CheckpointRef = Pick<SessionCheckpoint, 'session_id' | 'checkpoint_id' | 'git_ref'>;
export interface SessionTracebackInfo {
  enabled?: boolean;
  checkpoints: SessionCheckpoint[];
  runtime?: string;
  blocked?: 'unfinished' | 'unsupported' | 'noTranscript';
}

export interface CheckpointEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface CheckpointFile {
  path: string;
  content: string;
  truncated: boolean;
}

export type HandoffAction = 'enable' | 'disable' | 'request' | 'force' | 'cancel' | 'cancel-agent';
export interface HandoffInfo {
  enabled?: boolean;
  role?: string | null;
  phase: 'idle' | 'pending' | 'finalizing';
  previous: string[];
  next: string[];
}

export interface RunSession {
  session_id: string;
  role: string;
  context: string | null;
  state: string;
  stop_reason: string | null;
  in_flight: boolean;
}

export interface InsightImportResult {
  ok: boolean;
  sessionId?: string;
  insightUrl?: string;
  imported?: boolean;
  framework?: string;
  error?: string;
}

export interface InsightStatusResult {
  running: boolean;
  port: number;
}

export interface ProviderValidation {
  success?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface SessionModelOption {
  model: string;
  providerIndex: number;
  thinkingModes?: ReviewerThinkingMode[];
}

export interface ProviderKey {
  key: string;
  masked: string;
  provider_index: number;
  model?: string;
  base_url?: string;
  runtime?: string;
  provider_kind?: string;
  worker_validation?: ProviderValidation;
  reviewer_validation?: ProviderValidation;
}

export interface ProviderKeyInput {
  key: string;
  model?: string;
  base_url?: string;
  runtime?: string;
}

export interface ProviderTestResult {
  success?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface WorkflowProgress {
  stage: 'export' | 'transfer' | 'import' | 'score';
  done?: number;
  total?: number;
}

export interface ExecutionBackendBridge {
  updateExperimentScore(
    workspaceId: string,
    id: string,
    createdAt: string,
    experimentId: string,
  ): Promise<ScoreSnapshot>;
  readWorkflowScore(workspaceId: string, runId: string, createdAt: string): Promise<WorkflowScore>;
  importWorkflow(
    workspaceId: string,
    runId: string,
    createdAt: string,
    onProgress: (progress: WorkflowProgress) => void,
  ): Promise<{ runId: string; complete: boolean; members: { memberId: string; sessionId: string | null }[] }>;
  startRun(input: CreateRunInput): Promise<Run>;
  listRuns(): Promise<Run[]>;
  getRun(runId: string): Promise<Run>;
  deleteLocalExperiment(workspaceId: string, experimentId: string): Promise<void>;
  listLocalExperiments(summariesOnly?: boolean): Promise<LocalExperiment[]>;
  getRunEvidence(runId: string, createdAt: string): Promise<RunEvidence | undefined>;
  listExperimentRemotes(): Promise<string[]>;
  previewExperiment(
    runId: string,
    createdAt: string,
    remote: string,
    experimentId?: string,
  ): Promise<ExperimentSharePreview>;
  shareExperiment(
    runId: string,
    createdAt: string,
    remote: string,
    confirmation: ExperimentShareConfirmation,
    experimentId?: string,
  ): Promise<'published' | 'already-shared'>;
  experimentInsightDetails(
    remote: string,
    id: string,
    tip: string,
    retry?: boolean,
  ): Promise<ExperimentInsightDetails>;
  prepareExperimentInsight(remote: string, id: string, tip: string): Promise<ExperimentInsightUploadTarget>;
  uploadExperimentInsight(
    remote: string,
    id: string,
    tip: string,
    sessionId: string,
    submitter: string,
  ): Promise<SharedExperiment>;
  openExperimentInsight(
    remote: string,
    id: string,
    tip: string,
    target?: 'score',
  ): Promise<ExperimentInsightOpenResult>;
  saveExperiment(runId: string, createdAt: string): Promise<RunEvidence>;
  retryExperiment(runId: string, createdAt: string): Promise<RunEvidence>;
  commitExperiment(runId: string, createdAt: string, message: string, experimentId?: string): Promise<RunEvidence>;
  stopRun(runId: string): Promise<void>;
  rollbackNodes(
    runId: string,
    targets: import('./graphRollback').RollbackTarget[],
    rootEpoch: number,
  ): Promise<string>;
  getRunGraph(runId: string): Promise<import('./runGraph').GraphSnapshot>;
  getRunSessions(runId: string): Promise<RunSession[]>;
  injectPrompt(runId: string, sessionId: string, prompt: string): Promise<void>;
  setSessionPaused(sessionId: string, paused: boolean): Promise<void>;
  sendSessionReply(sessionId: string, text: string): Promise<void>;
  importToInsight(sessionId: string): Promise<InsightImportResult>;
  insightStatus(): Promise<InsightStatusResult>;
  listProviders(): Promise<ProviderKey[]>;
  breatherEnabled(): Promise<boolean | undefined>;
  getSessionTraceback(id?: string): Promise<SessionTracebackInfo>;
  setSessionTracebackEnabled(enabled: boolean): Promise<void>;
  listCheckpointFiles(ref: CheckpointRef, path: string): Promise<CheckpointEntry[]>;
  readCheckpointFile(ref: CheckpointRef, path: string): Promise<CheckpointFile>;
  replaySession(ref: CheckpointRef, runtime: string): Promise<string>;
  getHandoff(id: string): Promise<HandoffInfo>;
  changeHandoff(id: string, action: HandoffAction): Promise<void>;
  getSessionRuntime(id: string): Promise<string | undefined>;
  getSessionPrompt(id: string, createdAt: string, preview: string): Promise<string | undefined>;
  listSessionModels(runtime: string): Promise<SessionModelOption[]>;
  listReviewerModels(): Promise<SessionModelOption[]>;
  saveProviders(keys: ProviderKeyInput[]): Promise<{ ok: boolean; error?: string }>;
  deleteProvider(providerIndex: number): Promise<void>;
  activateProvider(providerIndex: number): Promise<{ ok: boolean; activeIndex?: number }>;
  testProvider(providerIndex: number): Promise<ProviderTestResult>;
  testProviderKey(key: string, model: string, baseUrl: string, runtime?: string): Promise<ProviderTestResult>;
  subscribeRunEvents(runId: string, listener: (event: RunEvent) => void): () => void;
}
