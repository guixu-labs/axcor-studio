import type { LocalExperiment } from '../../shared/runEvidence';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
export const summaryPrefix = 'experiment-summaries:v1:';
export interface SummaryCache {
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
) {
  const { config, id, root } = workspace;
  const environment = config.container ? 'docker' : 'ssh';
  for (const record of records) {
    if (
      !record.summary ||
      record.executionEnvironment !== environment ||
      record.workspaceRoot !== root ||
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
    config.controllerPort;
  const cache: SummaryCache = {
    label,
    syncedAt: new Date().toISOString(),
    records: [...new Map(records.map(record => [record.experimentId, record])).values()],
  };
  storage.setItem(summaryPrefix + id, JSON.stringify(cache));
  return cache;
}
