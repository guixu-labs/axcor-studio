import { teamEnvironment } from './SharedExperimentPanel';
import { useExperimentEvidence } from './useExperimentEvidence';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CatalogEntry } from './ExperimentCatalog';
import type { Messages } from '../i18n';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';
import type { EvidenceFileChange } from '../../shared/runEvidence';
import { scoreDifference, scoreSettings } from '../../shared/experimentComparison';
import { experimentNotes } from './ExperimentNotes';
import { acceptanceStatus } from './EvidenceTests';
import { useReportError } from './WorkbenchErrorDialog';

export interface ComparisonActions {
  runActions: (entry: CatalogEntry) => { run?: () => void; score?: () => Promise<void> };
  open: (entry: CatalogEntry) => void;
}

function useEvidence(entry: CatalogEntry, offline: boolean, messages: Messages) {
  const { full, failed } = useExperimentEvidence('local' in entry ? entry.local : undefined, offline, messages);
  if ('remote' in entry) return { data: entry.record.report, changes: entry.record.changes };
  const data = full ? { ...full, scoreSnapshot: entry.local.scoreSnapshot } : entry.local;
  const notice =
    data.summary &&
    (offline ? messages.catalog.offline : failed ? messages.catalog.missing : messages.sharedExperiment.loading);
  return { data, changes: data.changes, notice };
}

export function ExperimentComparison({
  entries,
  messages,
  workspace,
  open,
  runActions,
  close,
}: ComparisonActions & {
  entries: CatalogEntry[];
  messages: Messages;
  workspace: Workspace;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const report = useReportError();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const offline = workspace.kind === 'ssh' && !workspace.connected;
  const sides = [useEvidence(entries[0], offline, messages), useEvidence(entries[1], offline, messages)];
  const { comparison: c, workflowScore: s, catalog: l, evidence: e } = messages;
  const scores = sides.map(side => side.data.scoreSnapshot);
  const delta = scoreDifference(scores[0], scores[1]);
  const columns = ['A', 'B'];
  const row = (label: string, values: (ReactNode | undefined)[], highlight = false, key = label) => {
    const changed = highlight && values.every(value => value != null) && values[0] !== values[1];
    return (
      <tr key={key} className={changed ? 'comparison-changed' : undefined}>
        <th scope="row">
          {label}
          {changed && c.different}
        </th>
        {values.map((value, i) => (
          <td key={i}>{value ?? s.unavailable}</td>
        ))}
      </tr>
    );
  };
  const files = sides.map(
    ({ changes }) => new Map<string, EvidenceFileChange>(changes?.map(file => [file.path, file])),
  );
  const logs = sides.map(({ data }) => new Map(data.standaloneLogs?.map(log => [log.path, log.content])));
  const paths = (maps: Map<string, unknown>[]) => [...new Set(maps.flatMap(map => [...map.keys()]))].sort();
  const scoreRow = (index: number) =>
    scores.map(score => {
      const item = score?.dimensions.find(d => d.id === 'D' + (index + 1));
      return item?.score ?? (item?.status === 'not-applicable' ? s.notApplicable : s.unavailable);
    });
  return (
    <dialog ref={ref} className="workbench-dialog experiment-comparison" aria-label={c.title} onClose={close}>
      <header>
        <strong>{c.title}</strong>
        <button className="secondary-button" onClick={close}>
          {messages.errorDialogClose}
        </button>
      </header>
      <p>
        {delta === undefined ? c.unknown : c.delta + ' ' + (delta > 0 ? '+' : '') + delta} · {c.context}
      </p>
      <table>
        <thead>
          <tr>
            <th>{l.name}</th>
            {entries.map((entry, i) => {
              const data = sides[i].data;
              const source = 'remote' in entry ? entry.remote : undefined;
              const { run, score } = runActions(entry);
              return (
                <th key={i} scope="col">
                  {columns[i]} ·{' '}
                  {
                    experimentNotes(
                      'remote' in entry ? (entry.record.notesOwner ?? workspace.id) : workspace.id,
                      data,
                      source,
                    ).name
                  }
                  <div className="comparison-actions">
                    <button
                      className="secondary-button"
                      onClick={() => {
                        close();
                        open(entry);
                      }}
                    >
                      {c.artifacts}
                    </button>
                    {run ? (
                      <button
                        className="secondary-button"
                        onClick={() => {
                          close();
                          run();
                        }}
                      >
                        {l.openRun}
                      </button>
                    ) : (
                      <small>{source ? l.teamRun : l.noRun}</small>
                    )}
                    {score && (
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          void score()
                            .then(close)
                            .catch(error => {
                              setBusy(false);
                              report(error);
                            });
                        }}
                      >
                        {busy ? messages.experimentInsight.opening : s.current}
                      </button>
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {row(
            messages.sharedExperiment.run,
            sides.map(({ data }) => data.runId + ' · ' + data.runCreatedAt),
          )}
          {row(
            l.source,
            entries.map(entry => ('local' in entry ? entry.local.workspaceRoot : entry.remote)),
          )}
          {row(
            l.workflow,
            sides.map(({ data }) => data.workflowPath),
            true,
          )}
          {row(
            messages.sharedExperiment.version,
            sides.map(({ data }) => data.sourceCommit),
            true,
          )}
          {row(
            messages.sharedExperiment.snapshot,
            sides.map(({ data }) =>
              'snapshotCommit' in data
                ? data.snapshotCommit
                : data.experiment?.state === 'committed'
                  ? data.experiment.commit
                  : data.snapshotTree,
            ),
            true,
          )}
          {row(
            c.env,
            entries.map(entry =>
              'local' in entry
                ? (entry.local.executionEnvironment ?? l.local) +
                  ' · ' +
                  (workspace.kind === 'ssh'
                    ? remoteWorkspaceLabel(workspace.config, entry.local.workspaceRoot)
                    : entry.local.workspaceRoot)
                : teamEnvironment(entry.record, messages),
            ),
            true,
          )}
          {row(
            c.input,
            scores.map(score => score?.inputHash && 'SHA-256 · ' + score.inputHash),
            true,
          )}
          {row(
            c.models,
            scores.map(score => score?.models?.slice().sort().join(', ') || undefined),
            true,
          )}
          {row(
            s.acceptance,
            sides.map(({ data }) =>
              data.test
                ? acceptanceStatus(data.test, e)
                : 'summary' in data && data.summary?.status
                  ? e.testStatus[data.summary.status]
                  : undefined,
            ),
            true,
          )}
          {row(
            s.snapshot,
            scores.map(score => score?.scoredAt ?? l.scoreMissing),
          )}
          {row(
            s.review,
            scores.map(score => score && [s[score.review], score.reviewer].filter(Boolean).join(' · ')),
            true,
          )}
          {row(
            s.settings,
            scores.map(
              score =>
                score &&
                scoreSettings(score)
                  .rules.map(
                    (v, i) =>
                      ['Insight', 'Scorer', s.rule, 'ID', s.settings, 'Prompt', 'SHA-256'][i] +
                      ' ' +
                      (v ?? (i === 4 ? s.defaultProfile : s.unavailable)),
                  )
                  .join(' · '),
            ),
            true,
          )}
          {row(
            s.weights,
            scores.map(
              score =>
                (score &&
                  scoreSettings(score)
                    .weights.map(([id, value]) => id + ' ' + value)
                    .join(' · ')) ||
                undefined,
            ),
            true,
          )}
          {row(
            s.total + ' / 100',
            scores.map(score => score?.total),
          )}
          {s.names.map((name, i) => row(name + ' / 100', scoreRow(i)))}
          {row(
            s.resources,
            scores.map(score => (
              <>
                {score?.totalTokens ?? s.unavailable} Token
                <br />
                {score?.durationMs ?? s.unavailable} ms
              </>
            )),
          )}
          {row(
            l.artifacts,
            sides.map(
              ({ changes, notice, data }) =>
                notice || (changes ? changes.length + (data.standaloneLogs?.length ?? 0) : c.noFiles),
            ),
          )}
          {paths(files).map(path => {
            const items = files.map(map => map.get(path));
            const [a, b] = items;
            const status =
              !a || !b
                ? sides.every(side => side.changes)
                  ? c.only + ' ' + (a ? 'A' : 'B')
                  : ''
                : a.kind !== b.kind
                  ? e.files + c.different
                  : a.diff == null || b.diff == null
                    ? c.unverified
                    : a.diff === b.diff && !!a.modeChanged === !!b.modeChanged
                      ? c.same
                      : c.changed;
            return row(
              path,
              items.map((item, i) =>
                item
                  ? [e.fileChange[item.kind], item.omitted && e.omitted[item.omitted], status]
                      .filter(Boolean)
                      .join(' · ')
                  : sides[i].changes
                    ? c.absent
                    : undefined,
              ),
              true,
              'file-' + path,
            );
          })}
          {paths(logs).map(path =>
            row(
              l.logs + ' · ' + path,
              logs.map((map, i) =>
                map.has(path)
                  ? logs[1 - i].has(path)
                    ? logs[1 - i].get(path) === map.get(path)
                      ? c.sameLog
                      : c.diffLog
                    : sides[1 - i].notice
                      ? l.missing
                      : c.only + ' ' + columns[i]
                  : sides[i].notice || c.absent,
              ),
              true,
              'log-' + path,
            ),
          )}
        </tbody>
      </table>
    </dialog>
  );
}
