import type { EvidenceFileChange } from './runEvidence';

export interface ExperimentDiffSide {
  id: string;
  runId: string;
  createdAt: string;
  source?: string;
  snapshot?: string;
  shared?: { remote: string; tip: string };
}
export interface ExperimentDiffRequest {
  a: ExperimentDiffSide;
  b: ExperimentDiffSide;
  target: 'workflow' | 'artifacts';
  file?: string;
}
export interface ExperimentDiffResult {
  files: EvidenceFileChange[];
  equal: string[];
}
