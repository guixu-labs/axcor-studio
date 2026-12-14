import type { SharedExperiment, SharedExperimentReport } from '../../shared/sharedExperiment';
import type { LocalExperiment } from '../../shared/runEvidence';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
export const summaryPrefix = 'experiment-summaries:v1:';
type TeamEntry = { remote: string; record: SharedExperiment };
type TeamSummary = Pick<
  SharedExperimentReport,
  | 'id'
  | 'runId'
  | 'runCreatedAt'
  | 'sourceCommit'
  | 'snapshotCommit'
  | 'executionEnvironment'
  | 'workflowPath'
  | 'scoreSnapshot'
  | 'outcome'
> & {
  remote: string;
  tip: string;
  artifacts: number;
  status: SharedExperimentReport['test']['status'] | 'unconfigured';
};

// Git reports have already passed publicScore. Keep only summary fields and counts, never report payloads.
function teamSummaries(project: string, entries: TeamEntry[]) {
  const rows = new Map<string, TeamSummary>();
  for (const { remote, record } of entries) {
    if (record.notesOwner !== project || !remote || /[\s:@]/.test(remote))
      throw new Error('Invalid team experiment source.');
    const {
      id,
      runId,
      runCreatedAt,
      sourceCommit,
      snapshotCommit,
      executionEnvironment,
      workflowPath,
      scoreSnapshot,
      outcome,
      test,
    } = record.report;
    rows.set(JSON.stringify([remote, record.tip]), {
      remote,
      tip: record.tip,
      id,
      runId,
      runCreatedAt,
      sourceCommit,
      snapshotCommit,
      executionEnvironment,
      workflowPath,
      scoreSnapshot,
      outcome,
      artifacts: record.changes.length + record.report.standaloneLogs.length,
      status: test.status === 'not-run' && test.reason === 'unconfigured' ? 'unconfigured' : test.status,
    });
  }
  return [...rows.values()];
}

export interface SummaryCache {
  team?: TeamSummary[];
  label: string;
  syncedAt: string;
  records: LocalExperiment[];
}

export function readSummaries(storage: Store, id: string): SummaryCache | undefined {
  try {
    const cached = JSON.parse(storage.getItem(summaryPrefix + id) ?? 'null');
    if (typeof cached?.syncedAt === 'string' && Array.isArray(cached.records)) return cached;
  } catch {
    // An unreadable cache can be replaced on the next successful refresh.
  }
}

export function cacheSummaries(
  storage: Store,
  workspace: Extract<Workspace, { kind: 'ssh' }>,
  records: LocalExperiment[],
  team: TeamEntry[] = [],
) {
  const { config, projectIdentity } = workspace;
  if (!projectIdentity) throw new Error('Cannot verify remote experiment identity. Reconnect and retry.');
  const environment = config.container ? 'docker' : 'ssh';
  for (const record of records) {
    if (
      !record.summary ||
      record.executionEnvironment !== environment ||
      record.projectIdentity !== projectIdentity ||
      record.test ||
      record.changes ||
      record.standaloneLogs
    )
      throw new Error('Invalid remote experiment summary.');
  }
  const label =
    remoteWorkspaceLabel(config) +
    (config.container ? ' · ' + config.container.id : '') +
    ' · SSH ' +
    (config.sshPort ?? 22) +
    ' · Controller ' +
    config.controllerPort +
    ' · ' +
    projectIdentity.slice(0, 10);
  const cache: SummaryCache = {
    label,
    team: teamSummaries(projectIdentity, team),
    syncedAt: new Date().toISOString(),
    records: [...new Map(records.map(record => [record.experimentId, record])).values()],
  };
  storage.setItem(summaryPrefix + projectIdentity, JSON.stringify(cache));
  return cache;
}
