import { useEffect, useState } from 'react';
import type { HandoffAction, HandoffInfo } from '../../shared/executionBackendIpc';
import type { Run } from '../../shared/protocol';
import type { Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

type Labels = Messages['runDetail']['handoff'];

export function BreatherSettings({ labels }: { labels: Labels }) {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(true);
  const reportError = useReportError();
  useEffect(() => {
    let cancelled = false;
    window.executionBackend
      .breatherEnabled()
      .then(value => {
        if (!cancelled) setEnabled(value);
      })
      .catch(reportError)
      .finally(() => setBusy(false));
    return () => {
      cancelled = true;
    };
  }, [reportError]);

  async function toggle() {
    setBusy(true);
    try {
      await window.executionBackend.changeHandoff('', enabled ? 'disable' : 'enable');
      setEnabled(!enabled);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="session-handoff">
      <strong>Breather · {labels.title}</strong>
      <span>{labels.scope}</span>
      {enabled === undefined ? (
        <span>{busy ? labels.loading : labels.missing}</span>
      ) : (
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void toggle()}>
          {enabled ? labels.disable : labels.enable}
        </button>
      )}
    </section>
  );
}

export function sessionName(run: Run | undefined, labels: Labels) {
  if (!run || run.workflowId === run.id) return '';
  const match = run.workflowId.match(/^[\da-f]{8}-(handoff|continue)-(\d+)$/i);
  return match ? (match[1] === 'handoff' ? labels.agent : labels.next) + ' ' + match[2] : run.workflowId;
}

export function useSessionHandoff(run: Run, active: boolean, open: boolean, labels: Labels, runs: Run[]) {
  const [info, setInfo] = useState<HandoffInfo>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const reportError = useReportError();
  const { id, status } = run;

  useEffect(() => {
    if (!active || busy) return;
    let cancelled = false;
    let timer: number;
    async function load() {
      try {
        const snapshot = await window.executionBackend.getHandoff(id);
        if (cancelled) return;
        setInfo(snapshot);
        setFailed(false);
        if (open || status === 'running' || snapshot.phase !== 'idle' || snapshot.next.length === 1) {
          timer = window.setTimeout(load, 5000);
        }
      } catch (error) {
        if (!cancelled) {
          setFailed(true);
          if (open) reportError(error);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, open, id, busy, revision, reportError, status]);

  async function change(action: HandoffAction) {
    setBusy(true);
    try {
      await window.executionBackend.changeHandoff(id, action);
      refresh(n => n + 1);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }

  // The chain can arrive before newly created sessions appear in the run list.
  const [related, setRelated] = useState<Run[]>([]);
  const ids = [...(info?.previous ?? []), ...(info?.next ?? [])];
  const known = new Map([...related, ...runs].map(item => [item.id, item]));
  const missing = ids.filter(target => !known.has(target));
  const missingKey = JSON.stringify(missing);
  useEffect(() => {
    const targets: string[] = JSON.parse(missingKey);
    if (!targets.length) return;
    let cancelled = false;
    void Promise.allSettled(targets.map(target => window.executionBackend.getRun(target))).then(results => {
      if (!cancelled)
        setRelated(previous => [
          ...previous,
          ...results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : [])),
        ]);
    });
    return () => {
      cancelled = true;
    };
  }, [missingKey]);

  const chain = [...(info?.previous ?? []), id, ...(info?.next ?? [])].map((target, index) => {
    const current = target === id;
    const item = current ? run : known.get(target);
    const agent =
      (current ? info?.role : item?.sessionRole) === 'handoff_agent' ||
      /^[\da-f]{8}-handoff-\d+$/i.test(item?.workflowId ?? '');
    const role = agent ? labels.agent : index === 0 ? labels.previous : labels.next;
    const name = index === 0 ? sessionName(item, labels) : undefined;
    return {
      target,
      current,
      agent,
      item,
      title: name && !name.startsWith(role) ? role + ' · ' + name : role,
    };
  });
  for (const role of [labels.agent, labels.next]) {
    const matches = chain.filter(entry => entry.title === role);
    if (matches.length > 1) matches.forEach((entry, index) => (entry.title = role + ' ' + (index + 1)));
  }
  const next = chain.slice((info?.previous.length ?? 0) + 1).find(entry => entry.item && !entry.agent);
  function describe() {
    if (failed) return labels.refresh;
    if (!info) return labels.loading;
    if (next) return labels.complete;
    if (info.phase !== 'idle') return labels[info.phase];
    if (info.role === 'handoff_agent') return labels.agent;
    if (chain.some(entry => entry.agent && entry.item?.status === 'running')) return labels.finalizing;
    if (info.enabled === undefined) return labels.missing;
    if (!info.enabled) return labels.disabled;
    return info.previous.length ? labels.received : labels.idle;
  }
  const summary = describe();
  return { info, busy, failed, change, chain, next, summary, retry: () => refresh(n => n + 1) };
}

export function SessionHandoff({
  state,
  running,
  labels,
  onOpen,
  onPlugins,
  onDocument,
  document,
}: {
  state: ReturnType<typeof useSessionHandoff>;
  running: boolean;
  labels: Labels;
  onOpen: (id: string) => void;
  onPlugins: () => void;
  onDocument?: (path: string) => void;
  document?: string;
}) {
  const { info, busy, failed, change, chain, summary, retry } = state;
  const button = (action: HandoffAction) => (
    <button type="button" className="secondary-button" disabled={busy} onClick={() => void change(action)}>
      {labels[action]}
    </button>
  );
  return (
    <section className="session-handoff" aria-busy={busy}>
      {failed ? (
        <button type="button" className="secondary-button" onClick={retry}>
          {labels.refresh}
        </button>
      ) : (
        <>
          <strong aria-live="polite">{summary}</strong>
          {info?.enabled && info.phase === 'pending' && button('cancel')}
          {info?.enabled && running && info.role === 'worker' && info.phase === 'idle' && (
            <>
              {button('request')}
              {button('force')}
            </>
          )}
          {running && info?.role === 'handoff_agent' && button('cancel-agent')}
        </>
      )}
      {chain.length > 1 && (
        <>
          <h3>{labels.history}</h3>
          <ol>
            {chain.map(({ target, current, title }) => (
              <li key={target} aria-current={current || undefined}>
                {current ? (
                  <span>
                    {title}
                    <small>{labels.current}</small>
                  </span>
                ) : (
                  <button type="button" onClick={() => onOpen(target)}>
                    {title}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {document && onDocument && /^[\w-]+-handoff-\d+-doc$/.test(document) && (
        <button type="button" className="secondary-button" onClick={() => onDocument(document)}>
          {labels.document}
        </button>
      )}
      <button className="handoff-settings" type="button" onClick={onPlugins}>
        {labels.settings} ↗
      </button>
    </section>
  );
}
