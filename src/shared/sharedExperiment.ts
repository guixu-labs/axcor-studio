import type { EvidenceFileChange, EvidenceRunOutcome, EvidenceTest } from './runEvidence';

export interface ExperimentLog {
  path: string;
  content: string;
}

export interface SharedExperimentReport {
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

export interface SharedExperiment {
  report: SharedExperimentReport;
  tip: string;
  changes: Array<Pick<EvidenceFileChange, 'path' | 'kind'>>;
  snapshotLogs: string[];
}

export interface ExperimentSharePreview extends Omit<SharedExperiment, 'tip'> {
  fingerprint: string;
  optionalLogs: ExperimentLog[];
}

export interface ExperimentShareConfirmation {
  fingerprint: string;
  logs: string[];
}
