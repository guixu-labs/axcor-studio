import type { ScoreSnapshot } from './workflowScore';
import type { ExperimentLog } from './sharedExperiment';

export type EvidenceRunOutcome = 'completed' | 'failed' | 'cancelled';
export const EVIDENCE_DIRTY_WORKSPACE = 'AXCOR_EVIDENCE_DIRTY_WORKSPACE';

export interface EvidenceFileChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  diff?: string;
  omitted?: 'binary' | 'limit';
  modeChanged?: boolean;
  fullContext?: boolean;
}

export type EvidenceTest =
  | {
      status: 'not-run';
      reason: 'unconfigured' | 'run-not-completed' | 'capture-failed' | 'start-failed';
      detail?: string;
    }
  | {
      status: 'passed' | 'failed' | 'interrupted';
      command: string;
      output: string;
      truncated: boolean;
      exitCode: number | null;
      signal: string | null;
      timedOut: boolean;
    };

export type RunExperiment =
  | { state: 'ready'; repository: string; baseCommit: string }
  | { state: 'committed'; branch: string; commit: string }
  | { state: 'unavailable'; error: string };

export interface ArtifactRules {
  include: string[];
  exclude: string[];
}

export interface RunEvidence {
  artifacts?: ArtifactRules;
  runName?: string;
  linkedSource?: string;
  scoreSnapshot?: ScoreSnapshot;
  manual?: boolean;
  executionEnvironment?: 'ssh' | 'docker';
  runId: string;
  runCreatedAt: string;
  workspaceRoot: string;
  projectIdentity?: string;
  executionDirectory?: string;
  baselineAt: string;
  capturedAt?: string;
  outcome?: EvidenceRunOutcome;
  state: 'awaiting-end' | 'collecting' | 'ready' | 'incomplete';
  sessionEnded?: boolean;
  changes?: EvidenceFileChange[];
  test?: EvidenceTest;
  error?: string;
  retryable?: boolean;
  experimentId?: string;
  sourceCommit?: string;
  inputBaseCommit?: string;
  snapshotTree?: string;
  experiment?: RunExperiment;
  workflowPath?: string;
  standaloneLogs?: ExperimentLog[];
}

export interface LocalExperiment extends RunEvidence {
  summary?: { artifacts?: number };
  experimentId: string;
}
