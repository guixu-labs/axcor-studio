import { recipeFor } from '../workbench/replay';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowsClockwise,
  ArrowDown,
  ArrowUp,
  CheckCircle,
  CircleNotch,
  Clock,
  MagnifyingGlass,
  PauseCircle,
  PlayCircle,
  Plus,
  StopCircle,
  TerminalWindow,
  TreeStructure,
  XCircle,
} from '@phosphor-icons/react';
import type { Run, RuntimeId } from '../../shared/protocol';
import type { Messages } from '../i18n';
import './runHistory.css';
export const runIcons = {
  completed: CheckCircle,
  failed: XCircle,
  running: CircleNotch,
  cancelled: StopCircle,
  paused: PauseCircle,
  queued: Clock,
};
export function RunState({ run, messages }: { run: Run; messages: Messages }) {
  const Icon = runIcons[run.status];
  return (
    <span className="history-status" data-status={run.status}>
      <Icon />
      {messages.runDetail.status[run.status]}
    </span>
  );
}
export type RunReadState = 'loading' | 'ready' | 'error' | 'disabled';
export interface HistoryProps {
  english: boolean;
  active: boolean;
  runs: Run[];
  state: RunReadState;
  refresh: () => void;
  inspect: (run: Run) => void;
  configure: (runtime: RuntimeId) => void;
  messages: Messages;
  workspaceId?: string;
}
function RunHistoryView({
  workspaceId,
  english,
  active,
  runs,
  state,
  refresh,
  inspect,
  configure,
  messages,
}: HistoryProps) {
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(0);
  const [oldest, setOldest] = useState(false);
  const last = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (active) last.current?.focus({ preventScroll: true });
  }, [active]);
  const title = english ? 'Run history' : '运行记录';
  const tabs = english
    ? ['All', 'In progress', 'Paused', 'Completed', 'Failed', 'Cancelled']
    : ['全部', '进行中', '已暂停', '已完成', '失败', '已停止'];
  const groups = ['', 'running', 'paused', 'completed', 'failed', 'cancelled'];
  if (state === 'disabled') {
    return (
      <section className="history-panel" aria-label={title} hidden={!active}>
        <p>{english ? 'Workflow execution is disabled in this collaboration demo.' : '协作演示未启用工作流执行。'}</p>
      </section>
    );
  }
  const loading = state === 'loading';
  const matches = runs
    .filter(r => !kind || r.runtimeId === kind)
    .filter(r =>
      [r.workflowId, '#' + r.id, r.workflowVersion?.path, r.workflowVersion?.commit].some(s =>
        s?.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    );
  const visible = matches
    .filter(r => !group || r.status === groups[group] || (group === 1 && r.status === 'queued'))
    .sort((a, b) => (oldest ? 1 : -1) * (Date.parse(a.createdAt) - Date.parse(b.createdAt)));
  const retry = english ? 'Refresh runs' : '刷新运行记录';
  return (
    <section className="history-panel" aria-label={title} hidden={!active}>
      <header>
        <h1>{title}</h1>
        {!loading && <small>{runs.length}</small>}
        <div />
        {!!runs.length && (
          <label>
            <MagnifyingGlass />
            <input
              aria-label={english ? 'Search runs' : '搜索运行'}
              value={query}
              placeholder={english ? 'Name, ID or commit' : '搜索名称、编号或提交'}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') setQuery('');
              }}
            />
          </label>
        )}
        <button title={retry} aria-label={retry} disabled={loading} onClick={refresh}>
          <ArrowsClockwise />
        </button>
        {!!runs.length && (
          <button className="primary-button" onClick={() => configure('workflow')}>
            <Plus />
            {english ? 'New run' : '新建运行'}
          </button>
        )}
      </header>
      {state === 'error' && (
        <div className="history-retry">
          {english ? 'Could not refresh runs' : '运行记录未更新'}
          <button onClick={refresh}>{english ? 'Retry' : '重试'}</button>
        </div>
      )}
      {!runs.length ? (
        <div className="history-empty">
          {loading ? (
            <p role="status">{english ? 'Loading runs…' : '正在读取运行记录…'}</p>
          ) : state === 'ready' ? (
            <>
              <PlayCircle size={36} />
              <h2>{english ? 'No runs yet' : '暂无运行记录'}</h2>
              <p>
                {english
                  ? 'Configure a workflow or start a standalone session.'
                  : '选择工作流或发起独立会话，确认启动后会在这里显示。'}
              </p>
              <div>
                <button className="primary-button" onClick={() => configure('workflow')}>
                  <TreeStructure />
                  {english ? 'Configure Graph' : '配置 Graph'}
                </button>
                <button onClick={() => configure('session')}>
                  <TerminalWindow />
                  {english ? 'Start a session' : '发起独立会话'}
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <>
          <div className="history-filters">
            {tabs.map((label, i) => (
              <button key={label} aria-pressed={group === i} onClick={() => setGroup(i)}>
                {label}{' '}
                <small>
                  {matches.filter(r => !i || r.status === groups[i] || (i === 1 && r.status === 'queued')).length}
                </small>
              </button>
            ))}
          </div>
          <div className="history-table">
            <div className="history-columns">
              <span>{english ? 'ID' : '编号'}</span>
              <span>{english ? 'Run' : '运行名称'}</span>
              <select
                aria-label={english ? 'Filter run type' : '筛选运行类型'}
                value={kind}
                onChange={e => setKind(e.target.value)}
              >
                <option value="">{english ? 'Type' : '类型'}</option>
                <option value="workflow">Graph</option>
                <option value="session">Session</option>
              </select>
              <span>{english ? 'Status' : '状态'}</span>
              <span>{english ? 'Execution' : '运行方式'}</span>
              <span>{english ? 'Commit' : '提交'}</span>
              <button onClick={() => setOldest(!oldest)}>
                {english ? 'Started' : '启动时间'}
                {oldest ? <ArrowUp /> : <ArrowDown />}
              </button>
            </div>
            {visible.map(run => {
              const recipe = workspaceId
                ? recipeFor(workspaceId, { runId: run.id, runCreatedAt: run.createdAt }).recipe
                : undefined;
              const commit = run.workflowVersion?.commit;
              return (
                <button
                  className="history-columns history-entry"
                  key={run.id}
                  title={run.workflowId + ' · ' + run.id}
                  onClick={e => {
                    last.current = e.currentTarget;
                    inspect(run);
                  }}
                >
                  <small title={run.id}>#{run.id}</small>
                  <span>
                    {run.runtimeId === 'session' ? <TerminalWindow /> : <TreeStructure />}
                    <strong>{run.workflowId}</strong>
                  </span>
                  <span>{run.runtimeId === 'session' ? 'Session' : 'Graph'}</span>
                  <RunState run={run} messages={messages} />
                  <span>
                    {recipe?.isolated === undefined
                      ? '—'
                      : recipe.isolated
                        ? english
                          ? 'Isolated'
                          : '隔离'
                        : english
                          ? 'Workspace'
                          : '当前工作区'}
                  </span>
                  <span title={commit}>{commit?.slice(0, 7) || '—'}</span>
                  <time dateTime={run.createdAt} title={new Date(run.createdAt).toLocaleString()}>
                    {new Date(run.createdAt).toLocaleString('sv-SE').slice(5, 16)}
                  </time>
                </button>
              );
            })}
            {!visible.length && (
              <div className="history-empty">
                <p>{english ? 'No matching runs' : '没有匹配的运行'}</p>
                <button
                  onClick={() => {
                    setGroup(0);
                    setKind('');
                    setQuery('');
                  }}
                >
                  {english ? 'Clear search and filters' : '清空筛选和搜索'}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export const RunHistory = memo(
  RunHistoryView,
  (previous, next) => !previous.active && !next.active && previous.workspaceId === next.workspaceId,
);
