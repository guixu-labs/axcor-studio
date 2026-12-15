import { useLayoutEffect, useRef, useState } from 'react';

type Translate = (zh: string, en: string) => string;
const operators = {
  text: ['contains', 'excludes'],
  number: ['>=', '<=', '>', '<', '=', 'range', 'missing'],
  date: ['today', 'week', 'month', 'dates'],
  list: ['oneOf'],
} as const;
type Kind = keyof typeof operators;
type Operator = (typeof operators)[Kind][number];
export type Condition = { op: Operator; values: string[] };
export type FilterValue = string[] | number | string | undefined;

function captions(t: Translate) {
  return {
    contains: t('包含', 'contains'),
    excludes: t('不包含', 'excludes'),
    '>=': '≥',
    '<=': '≤',
    '>': '>',
    '<': '<',
    '=': '=',
    range: t('介于', 'Between'),
    missing: t('未记录', 'Missing'),
    today: t('今天', 'Today'),
    week: t('近 7 天', 'Last 7 days'),
    month: t('近 30 天', 'Last 30 days'),
    dates: t('自定义日期', 'Custom dates'),
    oneOf: '',
  };
}

export function describeFilter({ op, values }: Condition, t: Translate) {
  if (op === 'oneOf') return values.join(' / ');
  if (op === 'range' || op === 'dates') return values.join(' – ');
  return [captions(t)[op], ...values].join(' ');
}

export function matchesFilter(value: FilterValue, { op, values }: Condition, today: Date) {
  const [a, b] = values;
  switch (op) {
    case 'oneOf':
      return Array.isArray(value) && value.some(v => values.includes(v));
    case 'contains':
    case 'excludes':
      return typeof value === 'string' && value.toLowerCase().includes(a.toLowerCase()) === (op === 'contains');
    case 'missing':
      return value == null;
    case 'today':
    case 'week':
    case 'month':
    case 'dates': {
      const start = op === 'dates' ? new Date(a + 'T00:00') : new Date(today);
      const end = op === 'dates' ? new Date(b + 'T00:00') : new Date(today);
      start.setDate(start.getDate() - (op === 'week' ? 6 : op === 'month' ? 29 : 0));
      end.setDate(end.getDate() + 1);
      return typeof value === 'number' && value >= start.getTime() && value < end.getTime();
    }
    default:
      if (typeof value !== 'number') return false;
      switch (op) {
        case '>':
          return value > Number(a);
        case '<':
          return value < Number(a);
        case '>=':
          return value >= Number(a);
        case '<=':
          return value <= Number(a);
        case '=':
          return value === Number(a);
        case 'range':
          return value >= Number(a) && value <= Number(b);
      }
  }
}

export function ExperimentColumnFilter({
  label,
  kind,
  anchor,
  condition,
  options,
  t,
  apply,
  close,
}: {
  label: string;
  kind: Kind;
  anchor: DOMRect;
  condition?: Condition;
  options: string[];
  t: Translate;
  apply: (condition?: Condition) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [op, setOp] = useState<Operator>(condition?.op ?? operators[kind][0]);
  const [values, setValues] = useState(condition?.values ?? []);
  const [search, setSearch] = useState('');
  const choices = options.filter(v => v.toLowerCase().includes(search.trim().toLowerCase()));
  const names = captions(t);
  const range = op === 'range' || op === 'dates';
  const fields = range ? 2 : kind === 'text' || (kind === 'number' && op !== 'missing') ? 1 : 0;
  const valid =
    op === 'oneOf'
      ? values.length > 0
      : values.length === fields &&
        values.every(v => v?.trim()) &&
        (!range || (op === 'dates' ? values[0] <= values[1] : Number(values[0]) <= Number(values[1])));
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    const place = () => {
      node.style.left = Math.max(8, Math.min(anchor.left, innerWidth - node.offsetWidth - 8)) + 'px';
      node.style.top = Math.max(8, Math.min(anchor.bottom + 5, innerHeight - node.offsetHeight - 8)) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      node.close();
    };
  }, [anchor]);
  return (
    <dialog
      className="experiment-filter-menu"
      aria-label={label}
      ref={ref}
      onCancel={close}
      onClick={e => {
        if (e.target === ref.current) close();
      }}
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          if (valid) apply({ op, values });
        }}
      >
        <strong>{label}</strong>
        {kind === 'list' ? (
          <>
            <input
              type="search"
              placeholder={t('搜索选项', 'Search values')}
              aria-label={t('搜索选项', 'Search values')}
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <div className="experiment-filter-options">
              {choices.map(v => (
                <label key={v} title={v}>
                  <input
                    type="checkbox"
                    checked={values.includes(v)}
                    onChange={e => setValues(e.target.checked ? [...values, v] : values.filter(item => item !== v))}
                  />
                  {v}
                </label>
              ))}
              {!choices.length && t('无匹配选项', 'No matching values')}
            </div>
          </>
        ) : (
          <>
            <select
              aria-label={t('条件', 'Condition')}
              value={op}
              onChange={e => {
                setOp(e.target.value as Operator);
                setValues([]);
              }}
            >
              {operators[kind].map(key => (
                <option key={key} value={key}>
                  {names[key]}
                </option>
              ))}
            </select>
            {Array.from({ length: fields }, (_, i) => {
              const title = range ? (i ? t('结束值', 'To') : t('起始值', 'From')) : t('筛选值', 'Value');
              return (
                <input
                  key={i}
                  aria-label={title}
                  placeholder={title}
                  type={kind === 'date' ? 'date' : kind}
                  step="any"
                  required
                  value={values[i] ?? ''}
                  onChange={e =>
                    setValues(
                      Array.from({ length: fields }, (_, index) =>
                        index === i ? e.target.value : (values[index] ?? ''),
                      ),
                    )
                  }
                />
              );
            })}
          </>
        )}
        <div className="experiment-filter-actions">
          {condition && (
            <button type="button" onClick={() => apply()}>
              {t('清除', 'Clear')}
            </button>
          )}
          <button type="button" className="secondary-button" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button className="primary-button" disabled={!valid}>
            {t('应用', 'Apply')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
