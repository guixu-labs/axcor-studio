import { useState, useId, type ReactNode } from 'react';
import { comparability } from '../../shared/experimentComparison';
import type { ScoreSnapshot } from '../../shared/workflowScore';
import { resolveWorkflow, median, flowKey, type Preferences } from '../workbench/catalogPreferences';
import type { DirectoryRow } from './ExperimentFilters';
import type { CatalogEntry } from './ExperimentCatalog';
import type { Messages } from '../i18n';
import './experimentTrends.css';

export function environmentKey(row: DirectoryRow) {
  if ('remote' in row.entry)
    return row.record.executionEnvironment ? row.record.executionEnvironment + '@' + row.source : '';
  const { local } = row.entry;
  return (local.executionEnvironment ?? 'local') + '@' + (local.projectIdentity ?? local.workspaceRoot);
}

type Metric = 'total' | 'durationMs' | 'totalTokens';
// Keep the axis readable for both tightly clustered scores and large token counts.
function scale(values: number[], metric: Metric) {
  const low = values.reduce((a, b) => Math.min(a, b));
  const high = values.reduce((a, b) => Math.max(a, b));
  const minimum = metric === 'total' ? 10 : metric === 'durationMs' ? 0.1 : 4;
  const span = Math.max(minimum, high - low, high * 0.1);
  const unit = 10 ** Math.floor(Math.log10(span / 4));
  const step = [1, 2, 2.5, 5, 10].map(n => n * unit).find(n => n >= span / 4)!;
  const maxBound = metric === 'total' ? 100 : Infinity;
  const start = Math.max(0, Math.floor((low - span * 0.12) / step) * step);
  const end = Math.min(maxBound, Math.ceil((high + span * 0.12) / step) * step);
  const min = Math.max(0, Math.min(start, end - 4 * step));
  const max = Math.min(maxBound, Math.max(end, min + 4 * step));
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
  return { ticks, y: (value: number) => (100 * (max - value)) / (max - min) };
}

export function ExperimentTrends({
  rows,
  prefs,
  messages: m,
  open,
  actions,
}: {
  actions: ReactNode;
  rows: DirectoryRow[];
  prefs: Preferences;
  messages: Messages;
  open: (entry: CatalogEntry) => void;
}) {
  const t = (zh: string, en: string) => (m.experiments === '实验' ? zh : en);
  const gradient = useId();
  const [flow, setFlow] = useState('');
  const [metric, setMetric] = useState<Metric>('total');
  const [version, setVersion] = useState(false);
  const [direct, setDirect] = useState(true);
  const [reference, setReference] = useState(true);
  const [selected, select] = useState('');

  const path = (r: DirectoryRow) => resolveWorkflow(prefs, r.workflow);
  const paths = [...new Set(rows.map(path))].filter(Boolean);
  const current = paths.includes(flow) ? flow : paths[0];
  if (!current)
    return (
      <section className="experiment-trends" aria-label={t('效果趋势', 'Experiment trends')}>
        <header>
          <span>{m.catalog.noMatch}</span>
          {actions}
        </header>
      </section>
    );
  const target = rows.filter(r => path(r) === current).sort((a, b) => a.timestamp - b.timestamp);
  const baseline = prefs.baselines[flowKey(current)];
  const anchor = target.filter(r => r.record.outcome === 'completed' && r.record.scoreSnapshot).at(-1);
  const score = baseline?.score ?? anchor?.record.scoreSnapshot;
  const environment = baseline?.environment ?? (anchor && environmentKey(anchor));
  const value = (s?: ScoreSnapshot) => {
    const n = s?.[metric];
    return n == null ? undefined : metric === 'durationMs' ? n / 1000 : n;
  };
  const format = (n: number) =>
    n.toLocaleString(undefined, { maximumFractionDigits: 3 }) + (metric === 'durationMs' ? ' s' : '');
  const serial = (row: DirectoryRow) => '#' + String(prefs.numbers[flowKey(row.id)]).padStart(3, '0');
  const comparison = baseline ? t('基线', 'baseline') : anchor ? serial(anchor) : '';
  const strict = direct && !!comparison;
  const groups = new Map<string, DirectoryRow[]>();
  let failed = 0,
    missing = 0,
    different = 0,
    unversioned = 0;
  for (const row of target) {
    if (row.record.outcome === 'failed' || row.record.outcome === 'cancelled') {
      failed++;
      continue;
    }
    if (value(row.record.scoreSnapshot) == null) {
      missing++;
      continue;
    }
    const key = version ? row.record.sourceCommit : row.key;
    if (!key) {
      unversioned++;
      continue;
    }
    if (
      comparison &&
      (row.record.outcome !== 'completed' ||
        comparability(score, row.record.scoreSnapshot, environment, environmentKey(row)) !== 'direct')
    ) {
      different++;
      if (strict) continue;
    }
    const items = groups.get(key) ?? [];
    items.push(row);
    groups.set(key, items);
  }
  const points = [...groups.entries()].map(([key, items]) => ({
    key,
    items,
    y: median(items.map(r => value(r.record.scoreSnapshot)!))!,
  }));
  const pointLabel = (point: (typeof points)[number]) =>
    version ? point.key.slice(0, 8) + ' · ' + point.items.length + t(' 次', ' runs') : serial(point.items[0]);
  const reveal = (key: string, items: DirectoryRow[]) => {
    if (items.length === 1) open(items[0].entry);
    else select(selected === key ? '' : key);
  };
  const members = points.find(p => p.key === selected)?.items;
  const baselineValue = value(baseline?.score);
  const line = reference ? baselineValue : undefined;
  const values = points.map(point => point.y);
  if (line != null) values.push(line);
  const { ticks, y } = scale(values.length ? values : [0], metric);
  const x = (i: number) => (100 * (i + 0.5)) / points.length;
  const coords = points.map((p, i) => x(i) + ',' + y(p.y)).join(' ');
  const metrics = { total: t('评分', 'Score'), durationMs: m.runDetail.elapsed, totalTokens: 'Token' };
  const exclusions = [
    failed && t(failed + ' 次失败或中止', failed + ' failed or cancelled'),
    missing && t(missing + ' 次缺少' + metrics[metric], missing + ' missing ' + metrics[metric]),
    unversioned && t(unversioned + ' 次缺少版本', unversioned + ' missing a version'),
  ].filter(Boolean);
  const scopeHelp = t(
    '仅统计输入、模型、执行环境和评分配置与 ' + comparison + ' 一致的成功实验。',
    'Successful runs matching ' + comparison + ' on input, models, environment and scoring settings.',
  );
  return (
    <section className="experiment-trends" aria-label={t('效果趋势', 'Experiment trends')}>
      <header>
        <div className="trend-metrics" role="group" aria-label={t('趋势指标', 'Metric')}>
          {(Object.keys(metrics) as Metric[]).map(key => (
            <button key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
              {metrics[key]}
            </button>
          ))}
        </div>
        {paths.length === 1 ? (
          <strong title={current}>{current}</strong>
        ) : (
          <select
            aria-label={t('趋势工作流', 'Trend workflow')}
            value={current}
            onChange={e => setFlow(e.target.value)}
          >
            {paths.map(p => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
        {comparison && (
          <select
            aria-label={t('实验范围', 'Experiment scope')}
            title={strict ? scopeHelp : undefined}
            value={strict ? 'matched' : 'all'}
            onChange={e => setDirect(e.target.value === 'matched')}
          >
            <option value="matched">
              {t(baseline ? '与基线同条件' : '与 ' + comparison + ' 同条件', 'Match ' + comparison)}
            </option>
            <option value="all">{t('全部有数据的实验', 'All recorded values')}</option>
          </select>
        )}
        <select
          aria-label={t('汇总方式', 'Aggregation')}
          value={version ? 'median' : 'run'}
          onChange={e => {
            setVersion(e.target.value === 'median');
            select('');
          }}
        >
          <option value="run">{t('按实验', 'By experiment')}</option>
          <option value="median">{t('按版本取中位数', 'Median by version')}</option>
        </select>
        {actions}
      </header>
      {points.length === 1 ? (
        <div className="trend-single">
          <button onClick={() => reveal(points[0].key, points[0].items)}>
            {pointLabel(points[0])} <strong>{format(points[0].y)}</strong>
          </button>
          {version
            ? t('只有一个版本，无法展示版本趋势', 'Only one version available')
            : t('只有一次实验，无法展示趋势', 'Only one experiment available')}
          {strict && different > 0 && (
            <button onClick={() => setDirect(false)}>{t('查看全部数据', 'Show all values')}</button>
          )}
        </div>
      ) : points.length ? (
        <div className="trend-chart">
          <div className="trend-axis" aria-hidden>
            {ticks.map(n => (
              <span key={n} style={{ top: y(n) + '%' }}>
                {format(n)}
              </span>
            ))}
          </div>
          <div className="trend-scroll">
            <div className="trend-plot" style={{ minWidth: points.length * (version ? 132 : 94) }}>
              {ticks.map(n => (
                <div key={n} className="trend-grid" style={{ top: y(n) + '%' }} />
              ))}
              {line != null && <div className="trend-reference" style={{ top: y(line) + '%' }} />}
              <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
                <defs>
                  <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
                    <stop stopColor="var(--accent)" stopOpacity=".18" />
                    <stop offset="1" stopColor="var(--accent)" stopOpacity=".01" />
                  </linearGradient>
                </defs>
                <polygon
                  points={x(0) + ',100 ' + coords + ' ' + x(points.length - 1) + ',100'}
                  fill={'url(#' + gradient + ')'}
                />
                <polyline
                  points={coords}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              {points.map((point, i) => {
                const row = point.items[0];
                return (
                  <button
                    key={point.key}
                    className="trend-point"
                    style={{ left: x(i) + '%', width: 100 / points.length + '%' }}
                    title={version ? point.key : row.name}
                    onClick={() => reveal(point.key, point.items)}
                  >
                    <span className="trend-dot" style={{ top: y(point.y) + '%' }}>
                      <b>{format(point.y)}</b>
                    </span>
                    <span className="trend-label">{pointLabel(point)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <p className="trend-empty">
          {strict && different
            ? t('没有同条件的实验', 'No matching experiments')
            : t('暂无可显示的' + metrics[metric] + '数据', 'No data for ' + metrics[metric])}
        </p>
      )}
      <div className="trend-info">
        {baselineValue != null && points.length > 1 && (
          <button aria-pressed={reference} className="trend-baseline" onClick={() => setReference(!reference)}>
            {t('基线', 'Baseline')} {format(baselineValue)}
          </button>
        )}
        {!!different &&
          (strict ? (
            <details>
              <summary>
                {t(
                  '已排除 ' + different + ' 次条件不同或信息不全的实验',
                  different + ' runs excluded by comparison criteria',
                )}
              </summary>
              {scopeHelp}
              {points.length !== 1 && (
                <button onClick={() => setDirect(false)}>{t('查看全部数据', 'Show all values')}</button>
              )}
            </details>
          ) : (
            <span>{t('包含条件不同或信息不全的实验，数值仅供参考。', 'Some conditions differ or are unknown.')}</span>
          ))}
        {!!exclusions.length && (
          <span>
            {t('未计入', 'Excluded')} · {exclusions.join(' · ')}
          </span>
        )}
      </div>
      {version && members && members.length > 1 && (
        <div className="trend-samples">
          {members.map(row => (
            <button key={row.key} onClick={() => open(row.entry)}>
              {serial(row)} · {row.name} · {format(value(row.record.scoreSnapshot)!)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
