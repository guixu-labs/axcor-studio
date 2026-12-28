import { useEffect, useState } from 'react';
import type { HandoffAction, HandoffInfo } from '../../shared/executionBackendIpc';
import type { Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

interface Props {
  id: string;
  running: boolean;
  active: boolean;
  labels: Messages['runDetail']['handoff'];
  onOpen: (id: string) => void;
}

export function SessionHandoff({ id, running, active, labels, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<HandoffInfo>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const reportError = useReportError();

  useEffect(() => {
    if (!active || !open || busy) return;
    let cancelled = false;
    let timer: number;
    async function load() {
      try {
        const snapshot = await window.executionBackend.getHandoff(id);
        if (cancelled) return;
        setInfo(snapshot);
        timer = window.setTimeout(load, 5000);
      } catch (error) {
        if (!cancelled) {
          setInfo(undefined);
          reportError(error);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, open, id, busy, revision, reportError, running]);

  async function change(action: HandoffAction) {
    setBusy(true);
    try {
      await window.executionBackend.changeHandoff(id, action);
      setInfo(undefined);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }
  const button = (action: HandoffAction) => (
    <button type="button" className="secondary-button" disabled={!active || busy} onClick={() => void change(action)}>
      {labels[action]}
    </button>
  );
  const link = (target: string, direction: string) => (
    <button key={target} type="button" className="secondary-button" onClick={() => onOpen(target)}>
      {direction} · {target}
    </button>
  );
  return (
    <details className="session-handoff" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{labels.title}</summary>
      {open && (
        <div aria-busy={busy}>
          {!info ? (
            <button type="button" className="secondary-button" disabled={busy} onClick={() => refresh(n => n + 1)}>
              {labels.refresh}
            </button>
          ) : (
            <>
              {info.previous.map(target => link(target, labels.previous))}
              {info.next.map(target => link(target, labels.next))}
              {info.enabled === undefined ? (
                <span>{labels.missing}</span>
              ) : (
                <>
                  <span>{labels.scope}</span>
                  {info.phase === 'idle' && button(info.enabled ? 'disable' : 'enable')}
                  {info.enabled && (
                    <>
                      <strong aria-live="polite">{labels[info.phase]}</strong>
                      {info.phase === 'pending' && button('cancel')}
                      {running && info.role === 'worker' && info.phase === 'idle' && (
                        <>
                          {button('request')}
                          {button('force')}
                        </>
                      )}
                    </>
                  )}
                </>
              )}
              {running && info.role === 'handoff_agent' && button('cancel-agent')}
            </>
          )}
        </div>
      )}
    </details>
  );
}
