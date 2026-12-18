import { teamEnvironment } from './SharedExperimentPanel';
import { useExperimentEvidence } from './useExperimentEvidence';
import { useState } from 'react';
import type { CatalogEntry } from './ExperimentCatalog';
import { messages as locales, type Messages } from '../i18n';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';
import type { EvidenceFileChange } from '../../shared/runEvidence';
import { comparability, scoreDifference, scoreSettings } from '../../shared/experimentComparison';
import { experimentNotes, displayName, compactTime, localRunTime } from './ExperimentNotes';
import { ExperimentFileDiff } from './ExperimentFileDiff';
import './experiment-comparison.css';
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
    (offline || entry.local.linkedSource
      ? messages.catalog.offline
      : failed
        ? messages.catalog.missing
        : messages.sharedExperiment.loading);
  return { data, changes: data.changes, notice };
}

export function ExperimentComparison({
  entries: originals,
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
  const [swapped, setSwapped] = useState(false);
  const [view, setView] = useState<'metrics' | 'workflow' | 'artifacts'>('metrics');
  const zh = messages === locales['zh-CN'];
  const entries = swapped ? [originals[1], originals[0]] : originals;
  const report = useReportError();
  const [busy, setBusy] = useState(false);
  const offline = workspace.kind === 'ssh' && !workspace.connected;
  const sides = [useEvidence(originals[0], offline, messages), useEvidence(originals[1], offline, messages)];
  if (swapped) sides.reverse();
  const { comparison: c, workflowScore: s, catalog: l, evidence: e } = messages;
  const scores = sides.map(side => side.data.scoreSnapshot);
  const totalLabel = scores
    .map(score => (score?.config.memberCount ? s.memberMean : s.total))
    .filter((v, i, a) => a.indexOf(v) === i)
    .join(' / ');
  const delta = scoreDifference(scores[0], scores[1]);
  const environments = entries.map(entry =>
    'local' in entry
      ? (entry.local.executionEnvironment ?? 'local') +
        '@' +
        (entry.local.projectIdentity ?? entry.local.workspaceRoot)
      : entry.record.report.executionEnvironment
        ? entry.record.report.executionEnvironment + '@' + entry.remote
        : undefined,
  );
  const comparable = comparability(scores[0], scores[1], environments[0], environments[1]);
  const sameFlow = sides[0].data.workflowPath && sides[0].data.workflowPath === sides[1].data.workflowPath;
  const completed = sides.every(side => side.data.outcome === 'completed');
  const level = comparable === 'direct' && (!sameFlow || !completed) ? 'reference' : comparable;
  const sharedPath = sameFlow ? sides[0].data.workflowPath : undefined;
  const file = sharedPath?.split('/').at(-1);
  const different: string[] = [];
  const missing: string[] = [];
  const check = (label: string, values: (string | undefined)[]) => {
    if (!values[0] || !values[1]) missing.push(label);
    else if (values[0] !== values[1]) different.push(label);
  };
  check(
    l.workflow,
    sides.map(side => side.data.workflowPath),
  );
  check(
    zh ? '运行参数' : 'Run parameters',
    scores.map(score => score?.inputHash),
  );
  check(
    c.models,
    scores.map(score => (score?.models?.length ? JSON.stringify([...score.models].sort()) : undefined)),
  );
  check(c.env, environments);
  const conditions = [
    different.length && (zh ? different.join('、') + '不同' : 'Differences in ' + different.join(', ')),
    missing.length && (zh ? missing.join('、') + '信息不全' : 'Missing ' + missing.join(', ')),
    !completed && (zh ? '未确认双方均已完成' : 'Completion not confirmed for both runs'),
    zh ? '分差仅供参考' : 'Reference only',
  ]
    .filter(Boolean)
    .join(zh ? '，' : '. ');
  const totalHint =
    level === 'incompatible'
      ? scores.some(score => !score)
        ? zh
          ? '缺少评分，无法计算分差。'
          : 'A score is missing.'
        : c.unknown
      : level === 'reference'
        ? c.delta + ' · ' + conditions
        : c.delta;
  const [onlyChanges, setOnlyChanges] = useState(false);
  type Status = 'changed' | 'equal' | 'uncertain';
  type Value = string | number | undefined | null;
  const groups = [c.metrics, c.setup, c.outputs].map(title => ({
    title,
    rows: [] as { label: string; values: Value[]; status: Status; note: string; short: boolean; tone?: string }[],
  }));
  const [metrics, setup, outputs] = groups;
  function add(
    group: typeof metrics,
    label: string,
    values: Value[],
    override?: Status,
    note?: string,
    short = false,
    unit?: string,
  ) {
    const status =
      override ?? (values.some(v => v == null) ? 'uncertain' : values[0] === values[1] ? 'equal' : 'changed');
    const [a, b] = values;
    let tone: string | undefined;
    if (
      status === 'changed' &&
      typeof a === 'number' &&
      typeof b === 'number' &&
      (unit || group === outputs || delta !== undefined)
    ) {
      const diff = Math.round((b - a) * 100) / 100;
      if (level === 'direct' && group === metrics) {
        tone = (unit ? diff < 0 : diff > 0) ? 'up' : 'down';
        note =
          (tone === 'up' ? (zh ? '改善 ' : 'Improved ') : zh ? '退化 ' : 'Declined ') + (diff > 0 ? '+' : '') + diff;
      } else note = (diff > 0 ? '+' : '') + diff;
    }
    group.rows.push({
      label,
      values: unit ? values.map(value => (value == null ? value : value + ' ' + unit)) : values,
      status,
      short,
      tone,
      note: note ?? (status === 'changed' ? c.different : c[status]),
    });
  }
  const files = sides.map(
    ({ changes }) => new Map<string, EvidenceFileChange>(changes?.map(file => [file.path, file])),
  );
  const logs = sides.map(({ data }) => new Map(data.standaloneLogs?.map(log => [log.path, log.content])));
  const paths = (maps: Map<string, unknown>[]) => [...new Set(maps.flatMap(map => [...map.keys()]))].sort();
  const scoreRow = (index: number) =>
    scores.map(score => {
      const item = score?.dimensions.find(d => d.id === 'D' + (index + 1));
      return item?.score ?? (item?.status === 'not-applicable' ? s.notApplicable : undefined);
    });
  add(
    metrics,
    totalLabel,
    scores.map(score => score?.total),
    level === 'incompatible' ? 'uncertain' : undefined,
    level === 'incompatible' ? (zh ? '不可比' : 'Not comparable') : undefined,
  );
  s.names.forEach((name, i) => add(metrics, name, scoreRow(i)));
  add(
    metrics,
    'Token',
    scores.map(score => score?.totalTokens),
    undefined,
    undefined,
    false,
    'Token',
  );
  add(
    metrics,
    messages.runDetail.elapsed,
    scores.map(score => score?.durationMs),
    undefined,
    undefined,
    false,
    'ms',
  );
  add(
    metrics,
    s.execution,
    sides.map(({ data }) => (data.outcome ? messages.runDetail.status[data.outcome] : undefined)),
  );
  add(
    setup,
    l.workflow,
    sides.map(({ data }) => data.workflowPath),
  );
  add(
    setup,
    messages.sharedExperiment.version,
    sides.map(({ data }) => data.sourceCommit),
    undefined,
    undefined,
    true,
  );
  add(
    setup,
    c.env,
    entries.map(entry =>
      'local' in entry
        ? (entry.local.linkedSource ??
          (entry.local.executionEnvironment ?? l.local) +
            ' · ' +
            (workspace.kind === 'ssh'
              ? remoteWorkspaceLabel(workspace.config, entry.local.workspaceRoot)
              : entry.local.workspaceRoot))
        : teamEnvironment(entry.record, messages),
    ),
  );
  add(
    setup,
    zh ? '运行参数' : 'Run parameters',
    scores.map(score => score?.inputHash),
    undefined,
    undefined,
    true,
  );
  add(
    setup,
    c.models,
    scores.map(score => score?.models?.slice().sort().join(', ') || undefined),
  );
  add(
    setup,
    s.review,
    scores.map(score => score && [s[score.review], score.reviewer].filter(Boolean).join(' · ')),
  );
  const settings = scores.map(score => score && scoreSettings(score));
  const ruleLabels = [
    'Insight',
    'Scorer',
    s.rule,
    'Profile ID',
    s.settings,
    zh ? '评审提示词版本' : 'Prompt version',
    zh ? '维度定义' : 'Definitions',
    zh ? '均分成员数' : 'Members in mean',
  ];
  ruleLabels.forEach((label, index) => {
    const values = settings.map(setting => setting?.rules[index]);
    if (values.some(v => v != null) || index === 2 || index === 6)
      add(setup, label, values, undefined, undefined, index === 6);
  });
  const weights = settings.map(setting => new Map(setting?.weights));
  for (const id of [...new Set(weights.flatMap(map => [...map.keys()]))].sort()) {
    const name = s.names[Number(id.slice(1)) - 1] ?? id;
    add(
      setup,
      s.weights + ' · ' + name,
      weights.map(map => {
        const weight = map.get(id);
        return weight == null ? undefined : Number((weight * 100).toFixed(4)) + '%';
      }),
      settings.every(Boolean) && !weights.every(map => map.has(id)) ? 'changed' : undefined,
    );
  }
  add(
    outputs,
    l.artifacts,
    sides.map(
      ({ changes, notice, data }) =>
        notice || (changes ? changes.length + (data.standaloneLogs?.length ?? 0) : c.noFiles),
    ),
    sides.some(side => !side.changes || side.notice) ? 'uncertain' : undefined,
  );
  for (const path of paths(files)) {
    const items = files.map(map => map.get(path));
    const [a, b] = items;
    const values = items.map((item, i) =>
      item
        ? [e.fileChange[item.kind], item.omitted && e.omitted[item.omitted]].filter(Boolean).join(' · ')
        : sides[i].changes
          ? c.absent
          : undefined,
    );
    if (!a || !b) {
      const known = sides.every(side => side.changes && !side.notice);
      add(outputs, path, values, known ? 'changed' : 'uncertain', known ? c.only + ' ' + (a ? 'A' : 'B') : undefined);
    } else if (a.kind !== b.kind || !!a.modeChanged !== !!b.modeChanged)
      add(outputs, path, values, 'changed', c.changed);
    else if (a.diff == null || b.diff == null) add(outputs, path, values, 'uncertain', c.unverified);
    else add(outputs, path, values, a.diff === b.diff ? 'equal' : 'changed', a.diff === b.diff ? c.same : c.changed);
  }
  for (const path of paths(logs)) {
    const both = logs.every(map => map.has(path));
    const known = sides.every(side => side.data.standaloneLogs && !side.notice);
    const same = logs[0].get(path) === logs[1].get(path);
    add(
      outputs,
      l.logs + ' · ' + path,
      logs.map(map => (map.has(path) ? l.logs : known ? c.absent : undefined)),
      both ? (same ? 'equal' : 'changed') : known ? 'changed' : 'uncertain',
      both ? (same ? c.sameLog : c.diffLog) : known ? c.only + ' ' + (logs[0].has(path) ? 'A' : 'B') : undefined,
    );
  }
  const rows = groups.flatMap(group => group.rows);
  const count = (status: Status) => rows.filter(row => row.status === status).length;
  return (
    <section className="experiment-comparison comparison-page" aria-label={c.title}>
      <header>
        <strong title={sharedPath}>{file || c.title}</strong>
        {view === 'metrics' && (
          <div className="comparison-counts">
            <b>
              {c.different} {count('changed')}
            </b>
            <span>
              {c.equal} {count('equal')}
            </span>
            <span>
              {c.uncertain} {count('uncertain')}
            </span>
          </div>
        )}
        {view !== 'workflow' && (
          <label>
            <input type="checkbox" checked={onlyChanges} onChange={event => setOnlyChanges(event.target.checked)} />
            {c.differences}
          </label>
        )}
        <button className="secondary-button" onClick={() => setSwapped(!swapped)}>
          {zh ? '交换顺序' : 'Swap A/B'}
        </button>
        <button className="secondary-button" onClick={close}>
          {messages.errorDialogClose}
        </button>
      </header>
      <nav aria-label={c.title}>
        {(['metrics', 'workflow', 'artifacts'] as const).map((tab, i) => (
          <button key={tab} aria-pressed={view === tab} onClick={() => setView(tab)}>
            {(zh ? ['指标', '工作流', '产物'] : ['Metrics', 'Workflow', 'Artifacts'])[i]}
          </button>
        ))}
      </nav>
      <table>
        <thead>
          <tr>
            <th>{view === 'metrics' ? c.field : zh ? '文件' : 'Files'}</th>
            {entries.map((entry, i) => {
              const data = sides[i].data;
              const source = 'remote' in entry ? entry.remote : undefined;
              const { run, score } = runActions(entry);
              const { name } = experimentNotes(
                'remote' in entry ? (entry.record.notesOwner ?? workspace.id) : workspace.id,
                data,
                source,
              );
              const side = i === 0 ? 'A' : 'B';
              const label =
                file && name === file + ' · ' + localRunTime(data.runCreatedAt)
                  ? compactTime(data.runCreatedAt)
                  : displayName(name, data.runCreatedAt);
              return (
                <th key={i} scope="col">
                  <details
                    className="comparison-side"
                    onBlur={event => {
                      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        event.currentTarget.open = false;
                        event.currentTarget.querySelector('summary')?.focus();
                      }
                    }}
                  >
                    <summary title={name}>
                      <b>{side}</b>
                      <span>{label}</span>
                    </summary>
                    <div
                      className="comparison-options"
                      onClick={event => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                      }}
                    >
                      <button onClick={() => open(entry)}>{c.artifacts}</button>
                      {run && <button onClick={run}>{l.openRun}</button>}
                      {score && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            setBusy(true);
                            void score()
                              .catch(report)
                              .finally(() => setBusy(false));
                          }}
                        >
                          {busy ? messages.experimentInsight.opening : s.current}
                        </button>
                      )}
                    </div>
                  </details>
                </th>
              );
            })}
            <th scope="col">{view === 'metrics' ? c.result : null}</th>
          </tr>
        </thead>
        {view === 'metrics' &&
          groups.map(group => {
            const visible = group.rows.filter(row => !onlyChanges || row.status === 'changed');
            return (
              visible.length > 0 && (
                <tbody key={group.title}>
                  <tr className="comparison-group">
                    <th colSpan={4} scope="rowgroup">
                      {group.title}
                    </th>
                  </tr>
                  {visible.map(({ label, values, status, note, short, tone }, index) => (
                    <tr key={index} data-state={status} data-tone={tone}>
                      <th scope="row">{label}</th>
                      {values.map((v, i) => (
                        <td key={i}>
                          {short && typeof v === 'string' ? (
                            <code title={v}>{v.slice(0, 12)}</code>
                          ) : (
                            (v ?? s.unavailable)
                          )}
                        </td>
                      ))}
                      <td
                        title={group === metrics && label === totalLabel ? totalHint : undefined}
                        aria-description={group === metrics && label === totalLabel ? totalHint : undefined}
                      >
                        <span>{note}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              )
            );
          })}
      </table>
      {view === 'metrics' ? (
        onlyChanges && !count('changed') && <p>{c.unchanged}</p>
      ) : (
        <ExperimentFileDiff
          entries={entries}
          workspace={workspace}
          messages={messages}
          target={view}
          onlyChanges={onlyChanges}
        />
      )}
    </section>
  );
}
