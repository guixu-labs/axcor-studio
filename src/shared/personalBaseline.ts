import type { ScoreSnapshot } from './workflowScore';
import type { LocalExperiment } from './runEvidence';

export interface FrozenBaseline {
  key: string;
  id: string;
  environment: string;
  score: ScoreSnapshot;
}

export const catalogKey = (project: string) => 'experiment-directory:v1:' + JSON.stringify(project);
export const localExperimentKey = (row: LocalExperiment) =>
  JSON.stringify([row.projectIdentity, row.linkedSource, row.experimentId]);
export const localEnvironment = (row: LocalExperiment) =>
  (row.executionEnvironment ?? 'local') + '@' + (row.projectIdentity ?? row.workspaceRoot);

// Keys may be arbitrary paths, including inherited Object property names.
export const flowKey = (value: string) => JSON.stringify(value);
export function resolveWorkflow(prefs: { aliases: Record<string, string> }, path: string) {
  return prefs.aliases[flowKey(path)] ?? path;
}

export function readPersonalBaseline(storage: Pick<Storage, 'getItem'>, project: string, workflow: string) {
  const raw = storage.getItem(catalogKey(project));
  if (!raw) return;
  const prefs = JSON.parse(raw);
  const selected = prefs.baselines[flowKey(resolveWorkflow(prefs, workflow))];
  if (!selected) return;
  const { key, id, environment, score } = selected;
  return { key, id, environment, score } as FrozenBaseline;
}

// Bind the result card to the exact scores without putting model names or input hashes in chat history.
export async function baselineFingerprint(before: ScoreSnapshot, after: ScoreSnapshot) {
  const bytes = new TextEncoder().encode(JSON.stringify([before, after]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-');
}
