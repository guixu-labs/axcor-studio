import { BaselineHistory } from './BaselineHistory';
import { catalogKey } from '../../shared/personalBaseline';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { Children, useEffect, useState, useRef, useMemo, type ReactNode } from 'react';
import type { Messages } from '../i18n';
import type { Workspace } from '../../shared/workspace';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { SharedExperimentReport } from '../../shared/sharedExperiment';
import type { CatalogEntry } from './ExperimentCatalog';
import { experimentNotes, localRunTime, compactTime, conclusionText } from './ExperimentNotes';
import { scoreLabel } from './ExperimentScore';
import { useReportError } from './WorkbenchErrorDialog';
import { comparability, scoreDifference } from '../../shared/experimentComparison';
import {
  defaults,
  numberRows,
  resolveWorkflow,
  linkWorkflow,
  replaceBaseline,
  flowKey,
  type Preferences,
  type Baseline,
} from '../workbench/catalogPreferences';
import { deliverables } from '../workbench/artifacts';
import { loadWorkbenchState } from '../workbench/storage';
import { ExperimentTrendDock } from './ExperimentTrendDock';
import { environmentKey } from './ExperimentTrends';
import {
  ExperimentColumnFilter,
  describeFilter,
  matchesFilter,
  type Condition,
  type FilterValue,
} from './ExperimentColumnFilter';
import './experimentDirectory.css';

export interface DirectoryRow {
  id: string;
  key: string;
  groupKey: string;
  name: string;
  tags: string[];
  workflow: string;
  source: string;
  evaluation: string;
  environment: string;
  timestamp: number;
  snapshot?: string;
  notes: ReturnType<typeof experimentNotes>;
  record: LocalExperiment | SharedExperimentReport;
  changes?: { path: string; kind: string }[];
  entry: CatalogEntry;
}
interface Props {
  rows: DirectoryRow[];
  project: string;
  messages: Messages;
  workspace: Workspace;
  controls: ReactNode;
  refresh: ReactNode;
  empty: ReactNode;
  onDeleted: (id: string) => void;
  open: (entry: CatalogEntry) => void;
  onCompare: (entries: CatalogEntry[]) => void;
}
const initial = {
  query: '',
  group: false,
  subset: 'active',
};
const baseWidths = {
  number: 78,
  name: 206,
  score: 82,
  delta: 122,
  status: 98,
  time: 154,
  version: 110,
  duration: 94,
  tokens: 94,
  environment: 92,
  workflow: 166,
  source: 125,
  evaluation: 134,
  model: 140,
  tags: 128,
  artifacts: 106,
  changes: 100,
  conclusion: 118,
};
type Column = keyof typeof baseWidths;
const columns = Object.keys(baseWidths) as Column[];
const viewDefaults = { widths: baseWidths, visible: columns.slice(0, 12), automatic: true };

const minWidth = 76;
const maxWidth = 480;
const clampWidth = (value: number) => Math.max(minWidth, Math.min(maxWidth, Math.round(value)));

function ColumnResize({
  label,
  width,
  reset,
  commit,
}: {
  label: string;
  width: number;
  reset: number;
  commit: (width: number) => void;
}) {
  const drag = useRef<{ id: number; x: number; col: HTMLTableColElement; start: number }>();
  return (
    <span
      className="column-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      tabIndex={0}
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        const th = event.currentTarget.closest('th')!;
        const col = th.closest('table')!.querySelectorAll('col')[th.cellIndex];
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, col, start: width };
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        // Resize the col directly while dragging. Persist once on release.
        current.col.style.width = clampWidth(current.start + event.clientX - current.x) + 'px';
      }}
      onPointerCancel={() => {
        if (drag.current) drag.current.col.style.width = drag.current.start + 'px';
        drag.current = undefined;
      }}
      onLostPointerCapture={event => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        drag.current = undefined;
        commit(parseInt(current.col.style.width, 10));
      }}
      onDoubleClick={() => commit(reset)}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return;
        event.preventDefault();
        commit(event.key === 'Home' ? reset : clampWidth(width + (event.key === 'ArrowLeft' ? -8 : 8)));
      }}
    />
  );
}

type Action = 'remove' | 'tag' | 'link';
const toggle = <T,>(values: T[], value: T) =>
  values.includes(value) ? values.filter(x => x !== value) : [...values, value];

function frozen(row: DirectoryRow, baseline: Baseline): CatalogEntry {
  const { entry } = row;
  return 'local' in entry
    ? { local: { ...entry.local, scoreSnapshot: baseline.score } }
    : { ...entry, record: { ...entry.record, report: { ...entry.record.report, scoreSnapshot: baseline.score } } };
}
export function ExperimentFilters({
  rows,
  project,
  messages: m,
  workspace,
  open,
  onCompare,
  controls,
  refresh,
  empty,
  onDeleted,
}: Props) {
  const report = useReportError();
  const l = m.catalog;
  const t = (zh: string, en: string) => (m.experiments === '实验' ? zh : en);
  const labels = {
    number: t('编号', 'No.'),
    name: l.name,
    workflow: l.workflow,
    score: t('评分', 'Score'),
    delta: t('较基线', 'vs baseline'),
    status: m.runDetail.result,
    version: t('版本', 'Version'),
    duration: m.runDetail.elapsed,
    tokens: 'Token',
    environment: m.comparison.env,
    time: m.runDetail.createdAt,
    source: l.source,
    evaluation: l.evaluation,
    model: m.comparison.models,
    tags: l.tag,
    artifacts: t('业务产物', 'Outputs'),
    changes: t('文件变更', 'Changes'),
    conclusion: t('结论', 'Conclusion'),
  };
  const storage = catalogKey(project);
  const [stored, setStored] = useState(() => loadWorkbenchState(storage, defaults()));
  useEffect(() => {
    function refreshBaseline(event: Event) {
      if ((event as CustomEvent).detail === storage) setStored(loadWorkbenchState(storage, defaults()));
    }
    window.addEventListener('axcor:baseline-updated', refreshBaseline);
    return () => window.removeEventListener('axcor:baseline-updated', refreshBaseline);
  }, [storage]);
  const prefs = useMemo(() => numberRows(stored, rows), [stored, rows]);
  const [view, setView] = useState(() => {
    const saved = loadWorkbenchState(storage + ':columns', viewDefaults);
    if (saved.automatic !== undefined) return { ...saved, widths: { ...baseWidths, ...saved.widths } };
    if (saved.visible.join() === 'name,workflow,score,status,version,duration,tokens,environment,time')
      return { ...viewDefaults, widths: { ...baseWidths, ...saved.widths } };
    // Preserve existing custom columns when splitting the name and score cells.
    const visible = saved.visible.flatMap(k =>
      k === 'name' ? ['number', k] : k === 'score' ? [k, 'delta'] : k === 'artifacts' ? [k, 'changes'] : [k],
    ) as Column[];
    return { widths: { ...baseWidths, ...saved.widths }, visible, automatic: false };
  });
  const [filters, setFilters] = useState(initial);
  const [sort, setSort] = useState<{ column: Column; descending: boolean }>({ column: 'time', descending: true });
  const [conditions, setConditions] = useState<Partial<Record<Column, Condition>>>({});
  const [menu, setMenu] = useState<{ column: Column; anchor: DOMRect }>();
  const active = columns.filter(k => conditions[k]);
  function change(column: Column, condition?: Condition) {
    setConditions(previous => ({ ...previous, [column]: condition }));
    setMenu(undefined);
  }
  const filterLabel = (k: Column) => (k === 'duration' ? labels[k] + t('（秒）', ' (s)') : labels[k]);
  const kind = (k: Column) => {
    if (k === 'time') return 'date';
    if (k === 'name' || k === 'number') return 'text';
    if (['score', 'duration', 'tokens', 'changes', 'artifacts'].includes(k)) return 'number';
    return 'list';
  };
  const [picked, setPicked] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [trends, setTrends] = useState(false);
  const [action, setAction] = useState<Action>();
  const [pending, setPending] = useState(false);
  const columnSettings = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const panel = columnSettings.current!;
    function dismiss(event: PointerEvent) {
      if (panel.open && !panel.contains(event.target as Node)) panel.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !panel.open) return;
      panel.open = false;
      panel.querySelector('summary')?.focus();
    }
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (action) dialog.current?.showModal();
  }, [action]);
  function save(next: Preferences) {
    try {
      localStorage.setItem(storage, JSON.stringify(next));
      setStored(next);
    } catch (error) {
      report(error);
    }
  }
  useEffect(() => {
    if (prefs !== stored) {
      try {
        localStorage.setItem(storage, JSON.stringify(prefs));
        setStored(prefs);
      } catch (error) {
        report(error);
      }
    }
  }, [stored, prefs, storage, report]);
  useEffect(() => {
    try {
      localStorage.setItem(storage + ':columns', JSON.stringify(view));
    } catch (error) {
      report(error);
    }
  }, [view, storage, report]);
  const { query, group, subset } = filters;
  const mapped = (r: DirectoryRow) => resolveWorkflow(prefs, r.workflow);
  const serial = (r: DirectoryRow) => '#' + String(prefs.numbers[flowKey(r.id)]).padStart(3, '0');
  const base = (r: DirectoryRow) => prefs.baselines[flowKey(mapped(r))];
  const byKey = new Map(rows.map(r => [r.key, r]));
  const chosen = picked.flatMap(k => byKey.get(k) ?? []);
  const first = chosen[0];
  const search = query.trim().toLocaleLowerCase();
  const inSubset = (r: DirectoryRow, key: string) =>
    (key === 'archived') === prefs.archived.includes(r.key) &&
    (key !== 'favorites' || prefs.favorites.includes(r.key)) &&
    (key !== 'baseline' || base(r)?.key === r.key);
  const metric = (r: DirectoryRow, key: string) => {
    const score = r.record.scoreSnapshot;
    switch (key) {
      case 'number':
        return prefs.numbers[flowKey(r.id)];
      case 'delta':
        return scoreDifference(base(r)?.score, score);
      case 'score':
        return score?.total;
      case 'duration':
        return score?.durationMs;
      case 'tokens':
        return score?.totalTokens;
      case 'version':
        return r.record.sourceCommit;
      case 'status':
        return r.record.outcome;
      case 'evaluation':
        return r.evaluation;
      case 'model':
        return score?.models?.join();
      case 'tags':
        return r.tags.join();
      case 'artifacts':
        return r.changes ? deliverables(r.changes, r.record.artifacts) : undefined;
      case 'changes':
        return r.changes?.length;
      case 'conclusion':
        return r.notes.conclusion;
      case 'workflow':
        return r.workflow;
      case 'environment':
        return r.environment;
      case 'source':
        return r.source;
      case 'name':
        return r.name;
      default:
        return r.timestamp;
    }
  };
  function valueFor(row: DirectoryRow, column: Column): FilterValue {
    const score = row.record.scoreSnapshot;
    switch (column) {
      case 'number':
        return serial(row);
      case 'name':
        return row.name;
      case 'duration':
        return score?.durationMs == null ? undefined : score.durationMs / 1000;
      case 'status':
        return [row.record.outcome ? m.runDetail.outcome[row.record.outcome] : '—'];
      case 'workflow':
        return [mapped(row) || '—'];
      case 'model':
        return score?.models?.length ? score.models : ['—'];
      case 'tags':
        return row.tags.length ? row.tags : ['—'];
      case 'conclusion':
        return [conclusionText(row.notes.conclusion, m)];
      case 'delta': {
        const reference = base(row);
        if (reference?.key === row.key) return [t('基线', 'Baseline')];
        const delta = scoreDifference(reference?.score, score);
        if (delta == null) return ['—'];
        return [delta > 0 ? t('提升', 'Improved') : delta < 0 ? t('下降', 'Declined') : t('持平', 'Unchanged')];
      }
      default: {
        const value = metric(row, column);
        return kind(column) === 'list' ? [String(value ?? '—')] : value;
      }
    }
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const matches = (row: DirectoryRow, except?: Column) =>
    (!search || [row.name, row.workflow, serial(row)].join(' ').toLocaleLowerCase().includes(search)) &&
    active.every(k => k === except || matchesFilter(valueFor(row, k), conditions[k]!, today));
  const matching = rows.filter(row => matches(row));
  const visible = matching.filter(r => inSubset(r, subset));
  const count = (key: string) => new Set(matching.filter(r => inSubset(r, key)).map(r => r.groupKey)).size;
  function optionsFor(column: Column) {
    if (kind(column) !== 'list') return [];
    const options = new Set(conditions[column]?.values);
    for (const row of rows) {
      if (!inSubset(row, subset) || !matches(row, column)) continue;
      const values = valueFor(row, column);
      if (Array.isArray(values)) values.forEach(value => options.add(value));
    }
    return [...options].sort();
  }
  visible.sort((a, b) => {
    if (group && mapped(a) !== mapped(b)) return mapped(a).localeCompare(mapped(b));
    const left = metric(a, sort.column);
    const right = metric(b, sort.column);
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    const diff =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right));
    return sort.descending ? -diff : diff;
  });
  const groups = new Map<string, DirectoryRow[]>(),
    variants = new Map<string, Set<string>>();
  for (const r of rows) {
    const keys = variants.get(r.id) ?? new Set<string>();
    variants.set(r.id, keys.add(r.groupKey));
  }
  for (const row of visible) {
    const list = groups.get(row.groupKey) ?? [];
    list.push(row);
    groups.set(row.groupKey, list);
  }
  const items = [...groups.values()];
  const archivedOnly = !items.length && !!rows.length && rows.every(row => prefs.archived.includes(row.key));
  const searchBox = useRef<HTMLInputElement>(null);
  const facets = (
    <div className="directory-facets">
      {Object.entries({
        active: l.all,
        favorites: t('收藏', 'Favorites'),
        baseline: t('基线实验', 'Baselines'),
        archived: t('已归档', 'Archived'),
      }).map(([key, label]) => (
        <button
          key={key}
          aria-label={label}
          aria-pressed={subset === key}
          onClick={() => setFilters({ ...filters, subset: key })}
        >
          {label} <span>{count(key)}</span>
        </button>
      ))}
    </div>
  );
  const showSource = rows.some(r => 'remote' in r.entry || r.entry.local.linkedSource);
  const showWorkflow =
    new Set(rows.map(r => r.workflow)).size > 1 ||
    rows.some(r => r.workflow && !r.name.startsWith(r.workflow.split('/').at(-1) + ' · '));
  const multipleSources =
    [...groups.values()].some(group => group.length > 1) || [...variants.values()].some(keys => keys.size > 1);
  const hasBaseline = rows.some(r => base(r));
  const codes = columns.filter(k => {
    if (k === 'source' && multipleSources) return true;
    if (!view.visible.includes(k)) return false;
    if (k === 'delta') return hasBaseline;
    if (view.automatic && k === 'source') return showSource;
    if (view.automatic && k === 'workflow') return showWorkflow && !group;
    return true;
  });
  const single = chosen.length === 1 && first;
  const baseline = single ? base(single) : undefined;
  const baselineRow = baseline && byKey.get(baseline.key);
  const current = single && baseline?.key === single.key;
  const changed =
    current && baseline && JSON.stringify(baseline.score) !== JSON.stringify(first.record.scoreSnapshot);
  function updateBaseline() {
    if (!single || !first.record.scoreSnapshot) return;
    save(
      replaceBaseline(prefs, mapped(first), {
        id: first.id,
        key: first.key,
        environment: environmentKey(first),
        name: first.name,
        score: first.record.scoreSnapshot,
      }),
    );
  }
  const deletable = single && workspace.kind === 'local' && 'local' in first.entry && !first.entry.local.linkedSource;
  const held = single && Object.values(prefs.baselines).some(b => b.id === first.id);
  async function submit(data: FormData) {
    if (pending || !chosen.length) return;
    setPending(true);
    try {
      const value = String(data.get('value') ?? '').trim();
      if (action === 'remove') {
        if (!deletable || held) return;
        await window.executionBackend.deleteLocalExperiment(workspace.id, first.id);
        onDeleted(first.id);
      } else if (action === 'tag') {
        if (!value) throw new Error(t('请输入标签。', 'Enter a tag.'));
        for (const { notes } of chosen) {
          const { key, ...fields } = notes;
          localStorage.setItem(key, JSON.stringify({ ...fields, tags: [...new Set([...fields.tags, value])] }));
        }
        window.dispatchEvent(new Event('axcor:experiment-notes'));
      } else if (action === 'link') {
        if (!value || !single) return;
        if (base(first) && (base(first)?.key === first.key || first.workflow === mapped(first))) {
          throw new Error(t('请先解除原工作流基线。', 'Clear the original baseline first.'));
        }
        save(linkWorkflow(prefs, first.workflow, value));
        change('workflow');
      }
      dialog.current?.close();
      setPicked([]);
    } catch (error) {
      report(error);
    } finally {
      setPending(false);
    }
  }
  const actionLabels = {
    remove: t('删除本地实验', 'Delete local experiment'),
    tag: t('添加标签', 'Add tag'),
    link: t('关联工作流', 'Link workflow'),
  };
  const baseTitle = t('设为基线', 'Set baseline');
  function cell(row: DirectoryRow, col: Column, copies: DirectoryRow[]) {
    const { record, entry, name, notes, snapshot } = row;
    const score = record.scoreSnapshot;
    const baseline = base(row);
    const total = row.changes
      ? row.changes.length + (record.standaloneLogs?.length ?? 0)
      : 'summary' in record
        ? record.summary?.artifacts
        : undefined;
    const sourceLabel = 'remote' in entry ? m.sharedExperiment.team + ' · ' + row.source : row.source;
    const suffix = ' · ' + localRunTime(record.runCreatedAt);
    switch (col) {
      case 'number':
        return serial(row);
      case 'name':
        return (
          <button className="version-experiment-row" title={name} onClick={() => open(entry)}>
            <strong>{name.endsWith(suffix) ? name.slice(0, -suffix.length) : name}</strong>
            <span className="directory-sr">
              {sourceLabel} {row.environment} {record.runId} {scoreLabel(score, m)} {l.artifacts} · {total ?? '—'}{' '}
              {snapshot?.slice(0, 12)}
            </span>
          </button>
        );
      case 'score':
        return <strong title={scoreLabel(score, m)}>{score?.total ?? '—'}</strong>;
      case 'delta': {
        const delta = scoreDifference(baseline?.score, score);
        const grade = comparability(baseline?.score, score, baseline?.environment, environmentKey(row));
        if (baseline?.key === row.key) {
          const stale = score && score.scoredAt !== baseline.score.scoredAt;
          return (
            <span title={stale ? t('可更新基线', 'Update available') : undefined}>
              {t('基线', 'Baseline')} {baseline.score.total}
              {stale && ' ↻'}
            </span>
          );
        }
        if (delta == null) return '—';
        return (
          <span data-direction={grade === 'direct' ? Math.sign(delta) : 0}>
            {delta > 0 ? '+' : ''}
            {delta}
            {grade === 'reference' && t(' 仅供参考', ' Ref.')}
          </span>
        );
      }
      case 'time':
        return (
          <time dateTime={record.runCreatedAt} title={localRunTime(record.runCreatedAt)}>
            {compactTime(record.runCreatedAt)}
          </time>
        );
      case 'workflow':
        return <span title={record.workflowPath}>{record.workflowPath ?? '—'}</span>;
      case 'status':
        return record.outcome ? (
          <span data-outcome={record.outcome}>{m.runDetail.outcome[record.outcome]}</span>
        ) : (
          '—'
        );
      case 'version':
        return <code title={record.sourceCommit}>{record.sourceCommit?.slice(0, 8) ?? '—'}</code>;
      case 'duration':
        return score?.durationMs == null ? '—' : (score.durationMs / 1000).toFixed(1) + ' s';
      case 'tokens':
        return score?.totalTokens?.toLocaleString() ?? '—';
      case 'environment':
        return <span title={row.source}>{row.environment}</span>;
      case 'source':
        return (
          <>
            {copies.length > 1 ? (
              <button
                className="directory-sources"
                title={copies.map(r => r.source).join(' / ')}
                aria-expanded={expanded.includes(row.groupKey)}
                onClick={() => setExpanded(toggle(expanded, row.groupKey))}
              >
                {expanded.includes(row.groupKey) ? row.source : copies.length + t(' 个来源', ' sources')} ▾
              </button>
            ) : (
              <span title={sourceLabel}>{row.source}</span>
            )}
            {(variants.get(row.id)?.size ?? 0) > 1 && <span className="directory-conflict"> {l.conflict}</span>}
            {new Set(copies.map(r => JSON.stringify(r.record.scoreSnapshot))).size > 1 && (
              <span className="directory-conflict"> {l.scoreDiff}</span>
            )}
          </>
        );
      case 'evaluation':
        return row.evaluation;
      case 'model':
        return score?.models?.join(', ') || '—';
      case 'tags':
        return notes.tags.length ? '#' + notes.tags.join(' #') : '—';
      case 'artifacts':
        return row.changes ? deliverables(row.changes, record.artifacts) : '—';
      case 'changes':
        return row.changes?.length ?? '—';
      case 'conclusion':
        return conclusionText(notes.conclusion, m);
    }
  }
  return (
    <>
      <header className="directory-toolbar">
        <h2>{m.experiments}</h2>
        <input
          ref={searchBox}
          type="search"
          aria-label={l.search}
          placeholder={l.search}
          value={query}
          onChange={event => setFilters({ ...filters, query: event.target.value })}
        />
        {refresh}
        <button
          className="secondary-button"
          disabled={!rows.length}
          aria-label={l.group}
          title={l.group}
          aria-pressed={group}
          onClick={() => setFilters({ ...filters, group: !group })}
        >
          {t('分组', 'Group')}
        </button>
        <button
          className="secondary-button"
          disabled={!rows.length}
          aria-pressed={trends && !!rows.length}
          onClick={() => setTrends(!trends)}
        >
          {t('效果趋势', 'Trends')}
        </button>
        <details ref={columnSettings} className="directory-columns">
          <summary>{t('列设置', 'Columns')}</summary>
          <div>
            {columns.map(col => (
              <label key={col}>
                <input
                  type="checkbox"
                  disabled={
                    col === 'name' || (col === 'source' && multipleSources) || (col === 'delta' && !hasBaseline)
                  }
                  checked={codes.includes(col)}
                  onChange={() =>
                    setView({
                      ...view,
                      automatic: false,
                      visible: toggle(
                        !hasBaseline && view.visible.includes('delta') ? [...codes, 'delta'] : codes,
                        col,
                      ),
                    })
                  }
                />
                {labels[col]}
              </label>
            ))}
            <button className="secondary-button" onClick={() => setView({ ...viewDefaults, widths: view.widths })}>
              {t('恢复默认', 'Reset')}
            </button>
          </div>
        </details>
      </header>
      <div className="directory-views">
        {facets}
        <div className="condition-slot">
          {!!active.length && (
            <section className="directory-conditions" aria-label={l.filters}>
              <div className="condition-list">
                {active.map(column => {
                  const label = filterLabel(column) + ' ' + describeFilter(conditions[column]!, t);
                  return (
                    <div key={column}>
                      <button
                        title={label}
                        onClick={e => setMenu({ column, anchor: e.currentTarget.getBoundingClientRect() })}
                      >
                        {label}
                      </button>
                      <button
                        aria-label={t('移除', 'Remove ') + labels[column] + t('筛选', ' filter')}
                        onClick={() => change(column)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                onClick={() => {
                  setConditions({});
                  setFilters({ ...filters, query: '' });
                }}
              >
                {l.clear}
              </button>
            </section>
          )}
        </div>
        {controls}
      </div>
      {menu && (
        <ExperimentColumnFilter
          label={filterLabel(menu.column)}
          condition={conditions[menu.column]}
          kind={kind(menu.column)}
          anchor={menu.anchor}
          options={optionsFor(menu.column)}
          t={t}
          close={() => setMenu(undefined)}
          apply={condition => change(menu.column, condition)}
        />
      )}
      <div className="directory-split">
        <div className="directory-table-area">
          {!rows.length ? (
            empty
          ) : !items.length ? (
            <div className="directory-empty">
              <MagnifyingGlass size={30} aria-hidden />
              <strong>
                {archivedOnly && !search && !active.length
                  ? t('所有实验均已归档', 'All experiments are archived')
                  : l.noMatch}
              </strong>
              <button
                className="secondary-button"
                onClick={() => {
                  setConditions({});
                  setFilters({ ...filters, query: '', subset: archivedOnly ? 'archived' : 'active' });
                  searchBox.current?.focus();
                }}
              >
                {archivedOnly && !search && !active.length
                  ? t('查看已归档实验', 'Show archived experiments')
                  : t('清除条件', 'Clear all filters')}
              </button>
            </div>
          ) : (
            <div className="directory-scroll">
              <table aria-label={m.experiments}>
                <colgroup>
                  <col style={{ width: 36 }} />
                  <col style={{ width: 40 }} />
                  {codes.map(k => (
                    <col key={k} style={{ width: view.widths[k] }} />
                  ))}
                  {/* Empty space absorbs spare width without stretching user-sized columns. */}
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label={t('选择当前列表', 'Select visible')}
                        checked={visible.every(r => picked.includes(r.key))}
                        onChange={event =>
                          setPicked(
                            event.target.checked
                              ? [...new Set([...picked, ...visible.map(r => r.key)])]
                              : picked.filter(k => !visible.some(r => r.key === k)),
                          )
                        }
                      />
                    </th>
                    <th>☆</th>
                    {codes.map(k => (
                      <th
                        key={k}
                        scope="col"
                        data-column={k}
                        aria-sort={sort.column === k ? (sort.descending ? 'descending' : 'ascending') : undefined}
                      >
                        <div className="directory-column-head">
                          <button
                            aria-label={t('按' + labels[k] + '排序', 'Sort by ' + labels[k])}
                            title={labels[k]}
                            onClick={() => setSort({ column: k, descending: sort.column === k && !sort.descending })}
                          >
                            <span>{labels[k]}</span>
                            <span className="directory-sort" aria-hidden="true">
                              {sort.column === k && sort.descending ? '↓' : '↑'}
                            </span>
                          </button>
                          <button
                            className="directory-filter-icon"
                            aria-label={t('筛选', 'Filter by ') + labels[k]}
                            aria-haspopup="dialog"
                            data-active={!!conditions[k]}
                            title={conditions[k] ? describeFilter(conditions[k]!, t) : l.filters}
                            onClick={e => setMenu({ column: k, anchor: e.currentTarget.getBoundingClientRect() })}
                          >
                            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                              <path
                                d="M1.5 2.5h13L10 8v4.5l-4 1V8Z"
                                stroke="currentColor"
                                strokeWidth="1.4"
                                strokeLinejoin="round"
                                fill={conditions[k] ? 'currentColor' : 'none'}
                              />
                            </svg>
                          </button>
                        </div>
                        <ColumnResize
                          label={labels[k] + t('列宽', ' column width')}
                          width={view.widths[k]}
                          reset={baseWidths[k]}
                          commit={next =>
                            setView(previous =>
                              previous.widths[k] === next
                                ? previous
                                : { ...previous, widths: { ...previous.widths, [k]: next } },
                            )
                          }
                        />
                      </th>
                    ))}
                    <th aria-hidden="true" className="directory-spacer" />
                  </tr>
                </thead>
                {items.map((copies, i) => {
                  const row = copies[0];
                  return (
                    <tbody key={row.groupKey}>
                      {group && (!i || mapped(items[i - 1][0]) !== mapped(row)) && (
                        <tr>
                          <th colSpan={codes.length + 3}>
                            <h3>{mapped(row) || l.missing}</h3>
                          </th>
                        </tr>
                      )}
                      {(expanded.includes(row.groupKey) ? copies : [row]).map((r, j) => (
                        <tr key={r.key} data-selected={picked.includes(r.key)}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={m.comparison.title + ' · ' + r.name + ' · ' + r.source}
                              checked={picked.includes(r.key)}
                              onChange={() => setPicked(toggle(picked, r.key))}
                            />
                          </td>
                          <td>
                            <button
                              aria-label={t('收藏', 'Favorite') + ' · ' + r.name}
                              aria-pressed={prefs.favorites.includes(r.key)}
                              onClick={() => save({ ...prefs, favorites: toggle(prefs.favorites, r.key) })}
                            >
                              {prefs.favorites.includes(r.key) ? '★' : '☆'}
                            </button>
                          </td>
                          {codes.map(k => (
                            <td key={k} data-column={k}>
                              {cell(r, k, j ? [r] : copies)}
                            </td>
                          ))}
                          <td aria-hidden="true" className="directory-spacer" />
                        </tr>
                      ))}
                    </tbody>
                  );
                })}
              </table>
            </div>
          )}
          {!!chosen.length && (
            <div className="directory-actions">
              <strong>{t('已选 ' + chosen.length + ' 项', chosen.length + ' selected')}</strong>
              {chosen.length === 2 && (
                <button className="primary-button" onClick={() => onCompare(chosen.map(r => r.entry))}>
                  {m.comparison.title}
                </button>
              )}
              <button onClick={() => setAction('tag')}>{actionLabels.tag}</button>
              <button
                onClick={() => {
                  const ids = chosen.map(r => r.key);
                  save({
                    ...prefs,
                    archived:
                      subset === 'archived'
                        ? prefs.archived.filter(k => !ids.includes(k))
                        : [...new Set([...prefs.archived, ...ids])],
                  });
                  setPicked([]);
                }}
              >
                {subset === 'archived' ? t('恢复', 'Restore') : t('归档', 'Archive')}
              </button>
              {single && first.workflow && (
                <>
                  {(current || (baseline && !baselineRow)) && (
                    <button onClick={() => save(replaceBaseline(prefs, mapped(first)))}>
                      {t('解除基线', 'Clear baseline')}
                    </button>
                  )}
                  {first.record.scoreSnapshot && (!current || changed) && (
                    <button onClick={updateBaseline}>{changed ? t('更新基线', 'Update baseline') : baseTitle}</button>
                  )}
                  {workspace.kind === 'local' && !!prefs.history[flowKey(mapped(first))]?.length && (
                    <BaselineHistory
                      key={first.workflow}
                      project={project}
                      workflow={first.workflow}
                      english={m.experiments !== '实验'}
                    />
                  )}
                  {baseline && !current && (
                    <button
                      disabled={!baselineRow}
                      title={baseline.name}
                      onClick={() => baselineRow && onCompare([frozen(baselineRow, baseline), first.entry])}
                    >
                      {t('与基线对比', 'Compare with baseline')}
                    </button>
                  )}
                </>
              )}
              {single && (first.workflow || deletable) && (
                <MoreActions key={first.key} label={t('更多', 'More')}>
                  {!!first.workflow && <button onClick={() => setAction('link')}>{actionLabels.link}</button>}
                  {deletable && (
                    <button
                      disabled={!!held}
                      title={held ? t('请先解除基线', 'Clear the baseline first') : undefined}
                      onClick={() => setAction('remove')}
                    >
                      {actionLabels.remove}
                    </button>
                  )}
                </MoreActions>
              )}
              <button
                className="directory-clear"
                aria-label={m.comparison.clear}
                title={m.comparison.clear}
                onClick={() => setPicked([])}
              >
                ×
              </button>
            </div>
          )}
        </div>
        {trends && !!rows.length && (
          <ExperimentTrendDock
            storage={storage + ':trend-height'}
            close={() => setTrends(false)}
            rows={items.map(group => group[0])}
            messages={m}
            open={open}
            prefs={prefs}
          />
        )}
      </div>
      <dialog
        className="workbench-dialog"
        ref={dialog}
        aria-label={action && actionLabels[action]}
        onClose={() => setAction(undefined)}
      >
        {action && first && (
          <form
            onSubmit={event => {
              event.preventDefault();
              void submit(new FormData(event.currentTarget));
            }}
          >
            <h2>{actionLabels[action]}</h2>
            <p>
              {first.name}
              {chosen.length > 1 ? ' +' + (chosen.length - 1) : ''}
            </p>
            {action === 'remove' ? (
              <p>
                {t(
                  '确认删除这条本地记录？原运行、团队记录和 Insight 会话会保留。',
                  'Delete this record? The run, team records and Insight sessions will remain.',
                )}
              </p>
            ) : action === 'tag' ? (
              <input name="value" aria-label={l.tag} autoFocus />
            ) : (
              <label>
                {first.workflow} →{' '}
                <select name="value" defaultValue={mapped(first)}>
                  {[...new Set([first.workflow, ...rows.map(mapped)])].filter(Boolean).map(path => (
                    <option key={path}>{path}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="workbench-dialog-actions">
              <button
                className="secondary-button"
                disabled={pending}
                type="button"
                onClick={() => dialog.current?.close()}
              >
                {m.cancel}
              </button>
              <button className="primary-button" type="submit" disabled={pending}>
                {actionLabels[action]}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}

function MoreActions({ label, children }: { label: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setExpanded(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [expanded]);
  const actions = Children.toArray(children);
  if (actions.length < 2) return <>{actions}</>;
  return (
    <div
      ref={root}
      className="directory-more"
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false);
      }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          setExpanded(false);
          trigger.current?.focus();
        }
      }}
    >
      <button ref={trigger} aria-label={label} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {label} ▴
      </button>
      {expanded && (
        <div
          onClick={() => {
            setExpanded(false);
            trigger.current?.focus();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
