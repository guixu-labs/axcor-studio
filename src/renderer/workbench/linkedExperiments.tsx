import { useEffect, useState } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { SharedExperiment } from '../../shared/sharedExperiment';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { readSummaries, summaryPrefix, type SummaryCache } from './experimentCache';
import { loadWorkbenchState } from './storage';
import { useReportError } from '../components/WorkbenchErrorDialog';

export function localSummary(r: LocalExperiment): LocalExperiment {
  const {
    experimentId,
    runId,
    runCreatedAt,
    workflowPath,
    sourceCommit,
    snapshotTree,
    scoreSnapshot,
    state,
    outcome,
    baselineAt,
    projectIdentity,
    runName,
  } = r;
  return {
    experimentId,
    runId,
    runCreatedAt,
    workflowPath,
    sourceCommit,
    snapshotTree,
    scoreSnapshot,
    state,
    outcome,
    baselineAt,
    projectIdentity,
    workspaceRoot: '',
    runName,
    experiment: r.experiment?.state === 'committed' ? r.experiment : undefined,
    summary: { artifacts: r.changes ? r.changes.length + (r.standaloneLogs?.length ?? 0) : undefined },
  };
}

const linksKey = 'axcor:linked-experiment-projects:v1';
export function useLinkedExperiments(
  workspace: Workspace | undefined,
  personal: LocalExperiment[] | undefined,
  team: { remote: string; record: SharedExperiment }[] | undefined,
  messages: Messages,
  project?: string,
) {
  const report = useReportError();
  const zh = messages.experiments === '实验';
  const id =
    workspace?.kind === 'ssh'
      ? workspace.projectIdentity
      : (project ?? personal?.find(item => item.projectIdentity)?.projectIdentity ?? team?.[0]?.record.notesOwner);
  const [links, setLinks] = useState<string[][]>(() => loadWorkbenchState(linksKey, []));
  useEffect(() => {
    if (!id || !personal || workspace?.kind !== 'local') return;
    const cache: SummaryCache = {
      label: messages.catalog.local + ' · ' + workspace.root,
      syncedAt: new Date().toISOString(),
      records: personal.map(localSummary),
    };
    try {
      localStorage.setItem(summaryPrefix + id, JSON.stringify(cache));
    } catch (error) {
      report(error);
    }
  }, [id, personal, workspace, messages, report]);
  const linked: LocalExperiment[] = [];
  if (!id) return { linked, controls: null };
  const sources = Object.keys(localStorage)
    .filter(k => k.startsWith(summaryPrefix) && k !== summaryPrefix + id)
    .map(k => k.slice(summaryPrefix.length))
    .flatMap(key => {
      const cache = readSummaries(localStorage, key);
      if (!cache) return [];
      const pair = [key, id].sort();
      const checked = links.some(([a, b]) => a === pair[0] && b === pair[1]);
      if (checked) {
        linked.push(...cache.records.map(r => ({ ...r, linkedSource: cache.label })));
        for (const row of cache.team ?? []) {
          linked.push({
            linkedSource: cache.label + ' · ' + row.remote,
            projectIdentity: key,
            experimentId: row.id,
            runId: row.runId,
            runCreatedAt: row.runCreatedAt,
            baselineAt: row.runCreatedAt,
            workspaceRoot: '',
            executionEnvironment: row.executionEnvironment === 'local' ? undefined : row.executionEnvironment,
            outcome: row.outcome,
            state: 'ready',
            workflowPath: row.workflowPath,
            sourceCommit: row.sourceCommit,
            experiment: { state: 'committed', branch: row.remote, commit: row.snapshotCommit },
            scoreSnapshot: row.scoreSnapshot,
            summary: { artifacts: row.artifacts },
          });
        }
      }
      return (
        <label key={key} title={cache.syncedAt}>
          <input
            type="checkbox"
            checked={checked}
            onChange={() => {
              const next = checked ? links.filter(([a, b]) => a !== pair[0] || b !== pair[1]) : [...links, pair];
              try {
                localStorage.setItem(linksKey, JSON.stringify(next));
                setLinks(next);
              } catch (error) {
                report(error);
              }
            }}
          />
          {cache.label}
        </label>
      );
    });
  const controls = sources.length ? (
    <details className="linked-sources">
      <summary>{zh ? '关联环境' : 'Link environments'}</summary>
      <p>
        {zh
          ? '仅勾选同一项目的环境。展示上次同步的摘要。'
          : 'Select only the same project. Uses last synced summaries.'}
      </p>
      {sources}
    </details>
  ) : null;
  return { linked, controls };
}
