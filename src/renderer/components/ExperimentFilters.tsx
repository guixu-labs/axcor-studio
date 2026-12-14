import { useState } from 'react';
import type { Messages } from '../i18n';

interface ExperimentRow {
  key: string;
  name: string;
  tags: string[];
  workflow: string;
  source: string;
  acceptance: string;
  evaluation: string;
  timestamp: number;
}

const defaults = {
  query: '',
  tag: '',
  workflow: '',
  source: '',
  acceptance: '',
  evaluation: '',
  order: 'newest',
  group: false,
};

export function ExperimentFilters<T extends ExperimentRow>({
  rows,
  labels,
  children,
}: {
  rows: T[];
  labels: Messages['catalog'];
  children: (row: T) => JSX.Element;
}) {
  const [filters, setFilters] = useState(defaults);
  const { query, tag, workflow, source, acceptance, evaluation, order, group } = filters;
  const search = query.trim().toLocaleLowerCase();
  const visible = rows.filter(
    row =>
      row.name.toLocaleLowerCase().includes(search) &&
      (!tag || row.tags.includes(tag)) &&
      (!workflow || workflow === row.workflow) &&
      (!source || source === row.source) &&
      (!acceptance || acceptance === row.acceptance) &&
      (!evaluation || evaluation === row.evaluation),
  );
  visible.sort((a, b) => {
    if (group && a.workflow !== b.workflow) return a.workflow.localeCompare(b.workflow);
    if (order === 'name') return a.name.localeCompare(b.name);
    return order === 'oldest' ? a.timestamp - b.timestamp : b.timestamp - a.timestamp;
  });
  const select = (field: 'tag' | 'workflow' | 'source' | 'acceptance' | 'evaluation') => {
    const values = new Set(rows.flatMap(row => (field === 'tag' ? row.tags : row[field])));
    // A refresh or edit may remove the last matching record.
    if (filters[field]) values.add(filters[field]);
    return (
      <label>
        {labels[field]}
        <select value={filters[field]} onChange={event => setFilters({ ...filters, [field]: event.target.value })}>
          <option value="">{labels.all}</option>
          {[...values].sort().map(value => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
    );
  };
  return (
    <>
      <div className="experiment-filters">
        <input
          type="search"
          aria-label={labels.search}
          placeholder={labels.search}
          value={query}
          onChange={event => setFilters({ ...filters, query: event.target.value })}
        />
        <details>
          <summary>{labels.filters}</summary>
          {select('tag')}
          {select('workflow')}
          {select('source')}
          {select('acceptance')}
          {select('evaluation')}
          <label>
            {labels.order}
            <select value={order} onChange={event => setFilters({ ...filters, order: event.target.value })}>
              <option value="newest">{labels.newest}</option>
              <option value="oldest">{labels.oldest}</option>
              <option value="name">{labels.name}</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={group}
              onChange={event => setFilters({ ...filters, group: event.target.checked })}
            />
            {labels.group}
          </label>
        </details>
        {filters !== defaults && (
          <button type="button" className="secondary-button" onClick={() => setFilters(defaults)}>
            {labels.clear}
          </button>
        )}
        {!visible.length && <p className="sidebar-notice">{labels.noMatch}</p>}
      </div>
      <ul className="sidebar-list">
        {visible.map((row, index) => (
          <li key={row.key}>
            {group && visible[index - 1]?.workflow !== row.workflow && (
              <h3 className="sidebar-notice">{row.workflow}</h3>
            )}
            {children(row)}
          </li>
        ))}
      </ul>
    </>
  );
}
