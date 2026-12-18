import { useId, useRef, useState, type ReactNode } from 'react';
import {
  House,
  TreeStructure,
  PlayCircle,
  Sidebar,
  CheckCircle,
  XCircle,
  Clock,
  ClockCounterClockwise,
  StopCircle,
  PauseCircle,
  CircleNotch,
} from '@phosphor-icons/react';
import type { Run } from '../../shared/protocol';
import type { Messages } from '../i18n';
import { navigationSchema, type NavigationEntry, type NavigationId } from '../workbench/navigation';

interface NavigationRailProps {
  active?: NavigationId;
  onSelect: (item: NavigationEntry, fromHistory: boolean) => void;
  messages: Messages;
  english: boolean;
  configuring: boolean;
  workflows: boolean;
  home: boolean;
  showRecent: boolean;
  openHome: () => void;
  openWorkflows: () => void;
  toggle: () => void;
  runs: Run[];
  selectedRunId?: string;
  selectRun: (id: string) => void;
  showAll: () => void;
}

const indicators = {
  completed: CheckCircle,
  failed: XCircle,
  running: CircleNotch,
  cancelled: StopCircle,
  paused: PauseCircle,
  queued: Clock,
};

export function NavigationRail({
  active,
  onSelect,
  messages,
  english,
  configuring,
  home,
  workflows,
  showRecent,
  openHome,
  openWorkflows,
  toggle,
  runs,
  selectedRunId,
  selectRun,
  showAll,
}: NavigationRailProps): JSX.Element {
  const [all, setAll] = useState(false);
  const historyLabel = english ? 'Run history' : '运行记录';
  const files = english ? 'Files' : '文件';
  const recent = english ? 'Recent runs' : '最近运行';
  const history = [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const expandedHistory = all && showRecent;
  const choices = expandedHistory ? history : history.slice(0, 4);
  function item(label: string, icon: ReactNode, current: boolean, click: () => void, entry?: NavigationEntry) {
    const id = entry?.id;
    return (
      <button
        key={id ?? label}
        className={'rail-item' + (id === 'settings' ? ' rail-settings' : '') + (current ? ' active' : '')}
        type="button"
        title={label}
        aria-label={label}
        aria-current={current ? 'page' : undefined}
        aria-expanded={id === 'runs' ? showRecent && configuring && !all : undefined}
        onClick={() => {
          setAll(false);
          click();
        }}
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  }
  function destination(id: NavigationId, label?: string) {
    const entry = navigationSchema.find(i => i.id === id)!;
    const current = active === id && (id !== 'runs' || (configuring && !all)) && (id !== 'workbench' || !workflows);
    return item(label ?? messages[entry.label], entry.icon, current, () => onSelect(entry, expandedHistory), entry);
  }
  return (
    <nav className="navigation-rail" aria-label={messages.workbench}>
      {item(english ? 'Home' : '首页', <House />, home, openHome)}
      <small>{english ? 'Develop' : '开发'}</small>
      {item(english ? 'Workflows' : '工作流', <TreeStructure />, workflows, openWorkflows)}
      {destination('workbench', files)}
      {destination('versions', 'Git')}
      <small>{english ? 'Execute' : '执行'}</small>
      {destination('runs')}
      {item(historyLabel, <PlayCircle />, active === 'runs' && (all || !!selectedRunId), () => {
        setAll(true);
        showAll();
      })}
      {destination('experiments')}
      {!showRecent && (
        <button
          type="button"
          className="rail-item recent-trigger"
          title={recent}
          aria-label={recent}
          {...{ popovertarget: panelId }}
        >
          <ClockCounterClockwise />
        </button>
      )}
      <section className="runs-panel" id={panelId} ref={panel} {...(showRecent ? {} : { popover: 'auto' })}>
        <h2>{expandedHistory ? historyLabel : recent}</h2>
        <div role="listbox" aria-label={historyLabel} className="run-list">
          {choices.map(run => {
            const Icon = indicators[run.status];
            return (
              <button
                key={run.id}
                type="button"
                role="option"
                className="run-entry"
                data-status={run.status}
                aria-selected={run.id === selectedRunId}
                onClick={() => {
                  if (!showRecent) panel.current?.hidePopover();
                  selectRun(run.id);
                }}
                title={run.workflowId + ' · ' + run.id + ' · ' + new Date(run.createdAt).toLocaleString()}
              >
                <Icon aria-label={run.status} />
                <span className="run-entry-title">{run.workflowId}</span>
                {/^\d{1,6}$/.test(run.id) ? (
                  <span className="run-number">#{run.id}</span>
                ) : (
                  <time dateTime={run.createdAt}>
                    {new Date(run.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                )}
              </button>
            );
          })}
          {!choices.length && <p>{messages.noRuns}</p>}
        </div>
      </section>
      <div className="nav-foot">
        {destination('settings')}
        {destination('insight')}
        <button
          className="icon-button"
          aria-label={messages.toggleSidebar}
          title={messages.toggleSidebar}
          type="button"
          onClick={toggle}
        >
          <Sidebar />
        </button>
      </div>
    </nav>
  );
}
