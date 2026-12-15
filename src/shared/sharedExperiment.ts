import type { ScoreSnapshot } from './workflowScore';
import type { EvidenceFileChange, EvidenceRunOutcome, EvidenceTest } from './runEvidence';

export interface ExperimentLog {
  path: string;
  content: string;
}

export interface PublicNotes {
  name: string;
  purpose: string;
  conclusion: 'pending' | 'recommend' | 'improve' | 'reject';
  explanation: string;
  tags: string[];
}
export interface SharedExperimentReport {
  publicNotes?: PublicNotes;
  artifacts?: import('./runEvidence').ArtifactRules;
  executionEnvironment?: 'local' | 'ssh' | 'docker';
  scoreSnapshot?: ScoreSnapshot;
  schemaVersion: 1;
  id: string;
  snapshotCommit: string;
  sourceCommit: string;
  workflowPath?: string;
  runId: string;
  runCreatedAt: string;
  outcome: EvidenceRunOutcome;
  test: EvidenceTest;
  standaloneLogs: ExperimentLog[];
}

export interface SharedExperimentInsight {
  schemaVersion: 1;
  lakeIdentity: string;
  sid: string;
  recording: 'capture' | 'native';
}

export type ExperimentInsightStatus =
  'not-uploaded' | 'available' | 'unauthorized' | 'unconfigured' | 'different-lake' | 'missing' | 'unavailable';

export interface ExperimentInsightDetails {
  status: ExperimentInsightStatus;
  canUpload: boolean;
}

export interface ExperimentInsightUploadTarget {
  sessionId: string;
  submitter: string;
}

export interface ExperimentInsightOpenResult {
  status: ExperimentInsightStatus;
  path?: string;
}

export interface SharedExperiment {
  /** Reader's clone identity, never serialized into the published report. */
  notesOwner?: string;
  report: SharedExperimentReport;
  tip: string;
  insight?: SharedExperimentInsight;
  insightUnreadable?: true;
  changes: Array<Pick<EvidenceFileChange, 'path' | 'kind'>>;
  snapshotLogs: string[];
}

export interface ExperimentSharePreview extends Omit<SharedExperiment, 'tip'> {
  fingerprint: string;
  optionalLogs: ExperimentLog[];
}

export interface ExperimentShareConfirmation {
  publicNotes?: PublicNotes;
  artifacts?: import('./runEvidence').ArtifactRules;
  fingerprint: string;
  logs: string[];
}
