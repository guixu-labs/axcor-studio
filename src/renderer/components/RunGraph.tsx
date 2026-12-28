import { useEffect, useState } from 'react';
import type { Run, RunEvent } from '../../shared/protocol';
import { isTerminalRun } from '../../shared/run';
import type { GraphNode } from '../../shared/runGraph';
import type { Messages } from '../i18n';
import { useGraphRollback } from './GraphRollback';
import { GraphCanvas } from './GraphCanvas';
import { RunLog } from './RunLog';

interface Props {
  onReady: (ready: boolean) => void;
  run: Run;
  active: boolean;
  events: RunEvent[];
  messages: Messages;
}

export function RunGraph({ onReady, run, active, events, messages }: Props): JSX.Element {
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [sessions, setSessions] = useState(new Map<string, string>());
  const [stale, setStale] = useState(false);
  const [log, setLog] = useState(false);
  const [selected, select] = useState<string>();
  const [maximized, setMaximized] = useState<'graph' | 'log'>();
  const [logHeight, setLogHeight] = useState(38);
  const resize = (value: number) => setLogHeight(Math.min(72, Math.max(24, Math.round(value))));
  useEffect(() => {
    if (!maximized) return;
    const restore = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMaximized(undefined);
    };
    window.addEventListener('keydown', restore);
    return () => window.removeEventListener('keydown', restore);
  }, [maximized]);
  const terminal = isTerminalRun(run);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let retries = 2;
    async function refresh() {
      let updated = false;
      try {
        const next = await window.executionBackend.getRunGraph(run.id);
        if (disposed) return;
        updated = next.nodes.length > 0;
        if (updated) {
          setNodes(next.nodes);
          onReady(true);
        }
        if (next.sessions.length) setSessions(new Map(next.sessions));
      } catch {
        // Older controllers may have no projection. Keep the log or last snapshot available.
      }
      if (disposed) return;
      setStale(!updated);
      if (!terminal || (!updated && retries-- > 0)) timer = setTimeout(refresh, 1000);
    }
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [active, run.id, terminal, onReady]);
  const labels = messages.runDetail;
  const current = nodes.find(node => node.id === selected);
  const rollback = useGraphRollback({
    runId: run.id,
    nodes,
    events,
    selected,
    messages,
    enabled: active && !stale && (run.status === 'running' || run.status === 'paused'),
  });
  const logMax = maximized === 'log' && !!current;
  function toggleMax(target: 'graph' | 'log') {
    setMaximized(value => (value === target ? undefined : target));
  }
  if (!nodes.length || log)
    return (
      <RunLog
        graphSessions={sessions}
        events={events}
        messages={messages}
        action={
          nodes.length ? (
            <button type="button" className="secondary-button" onClick={() => setLog(false)}>
              {labels.graph}
            </button>
          ) : null
        }
      />
    );
  return (
    <section className="run-log-panel graph-monitor" data-maximized={maximized === 'graph'}>
      {rollback.modal}
      {rollback.status && (
        <div className="rollback-status" role="status">
          {rollback.status}
        </div>
      )}
      <GraphCanvas
        nodes={nodes}
        selected={current?.id}
        select={select}
        labels={labels}
        stale={stale || !active}
        hidden={logMax}
        maximized={maximized === 'graph'}
        toggleMax={() => toggleMax('graph')}
        showLog={() => {
          setMaximized(undefined);
          setLog(true);
        }}
      />
      {current && (
        <>
          {!logMax && (
            <div
              className="graph-split"
              role="separator"
              aria-label={labels.resizeLog}
              aria-orientation="horizontal"
              aria-valuemin={24}
              aria-valuemax={72}
              aria-valuenow={logHeight}
              tabIndex={0}
              onDoubleClick={() => resize(38)}
              onKeyDown={event => {
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  resize(logHeight + (event.key === 'ArrowUp' ? 5 : -5));
                }
              }}
              onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
              onPointerMove={event => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const rect = event.currentTarget.parentElement!.getBoundingClientRect();
                resize(((rect.bottom - event.clientY) * 100) / rect.height);
              }}
            />
          )}
          <div className="graph-log-slot" style={{ height: logMax ? '100%' : logHeight + '%' }}>
            <RunLog
              key={current.id}
              selectedNode={current}
              graphSessions={sessions}
              messages={messages}
              events={events}
              action={
                <div className="graph-controls">
                  {!terminal && rollback.button}
                  <button type="button" onClick={() => toggleMax('log')}>
                    {logMax ? labels.restore : labels.maximize}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMaximized(undefined);
                      select(undefined);
                    }}
                  >
                    {labels.hideLog}
                  </button>
                </div>
              }
            />
          </div>
        </>
      )}
    </section>
  );
}
