import { ArrowCounterClockwise, ArrowUp, FileText, Folder } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CheckpointRef, SessionCheckpoint, SessionTracebackInfo } from '../../shared/executionBackendIpc';
import type { Messages } from '../i18n';
import { AGENT_RUNTIME_OPTIONS } from '../sessionDefaults';
import { useReportError } from './WorkbenchErrorDialog';

type Props = { messages: Messages; session?: { id: string; onOpen: (id: string) => void } };
type Labels = Messages['traceback'];

export function SessionTraceback(props: Props) {
  const [open, setOpen] = useState(false);
  const labels = props.messages.traceback;
  return (
    <>
      <button type="button" className="secondary-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ArrowCounterClockwise />
        {props.session ? labels.title : labels.configure}
      </button>
      {open && createPortal(<TracebackDialog {...props} close={() => setOpen(false)} />, document.body)}
    </>
  );
}

function TracebackDialog({ messages, session, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<SessionTracebackInfo>();
  const [selected, select] = useState<string>();
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<'toggle' | 'replay'>();
  const busy = !!pending;
  const reportError = useReportError();
  const labels = messages.traceback;
  const id = session?.id;
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setInfo(undefined);
    window.executionBackend.getSessionTraceback(id).then(
      result => {
        if (cancelled) return;
        setInfo({ ...result, checkpoints: [...result.checkpoints].reverse() });
        setLoading(false);
      },
      error => {
        if (!cancelled) {
          setLoading(false);
          reportError(error);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, revision, reportError]);

  const checkpoints = info?.checkpoints ?? [];
  const checkpoint =
    checkpoints.find(item => item.checkpoint_id === selected) ?? checkpoints.find(available) ?? checkpoints[0];
  const runtime = AGENT_RUNTIME_OPTIONS.find(item => item.id === info?.runtime)?.label;
  const title = session ? labels.title : labels.configure;
  async function perform(action: 'toggle' | 'replay') {
    if (busy || info?.enabled === undefined) return;
    setPending(action);
    try {
      if (action === 'toggle') {
        await window.executionBackend.setSessionTracebackEnabled(!info.enabled);
        refresh(n => n + 1);
      } else if (session && checkpoint && info.runtime && !info.blocked) {
        const next = await window.executionBackend.replaySession(checkpoint, info.runtime);
        close();
        session.onOpen(next);
      }
    } catch (error) {
      reportError(error);
    } finally {
      setPending(undefined);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="workbench-dialog traceback-dialog"
      aria-label={title}
      onCancel={event => {
        if (busy) event.preventDefault();
      }}
      onClose={close}
    >
      <header>
        <h2>{title}</h2>
        <button
          type="button"
          className="secondary-button"
          disabled={busy || loading}
          onClick={() => refresh(n => n + 1)}
        >
          {loading ? labels.loading : labels.refresh}
        </button>
      </header>
      {info &&
        (info.enabled === undefined ? (
          <p>{labels.missing}</p>
        ) : (
          <section className="traceback-setting">
            <div>
              <strong>Agent Traceback · {info.enabled ? labels.enabled : labels.disabled}</strong>
              <p>{labels.scope}</p>
              {!session && <p>{labels.unsupported}</p>}
              {(!session || info.runtime === 'opencode') && <p>{labels.opencode}</p>}
            </div>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void perform('toggle')}>
              {pending === 'toggle' ? labels.pending : info.enabled ? labels.disable : labels.enable}
            </button>
          </section>
        ))}
      {session && info?.enabled && (
        <>
          {!checkpoint ? (
            <p>{labels.empty}</p>
          ) : (
            <>
              <label>
                {labels.checkpoint}
                <select value={checkpoint.checkpoint_id} disabled={busy} onChange={e => select(e.target.value)}>
                  {info.checkpoints.map(item => (
                    <option key={item.checkpoint_id} value={item.checkpoint_id}>
                      {new Date(item.created_at).toLocaleString()} · {messages.runDetail.iteration} {item.iteration}
                      {' · '}
                      {checkpointTrigger(item, labels)}
                      {' · '}
                      {item.checkpoint_id}
                    </option>
                  ))}
                </select>
              </label>
              {available(checkpoint) ? (
                <Snapshot key={checkpoint.checkpoint_id} checkpoint={checkpoint} labels={labels} />
              ) : (
                <p>
                  {labels.unavailable} · {checkpoint.status}
                </p>
              )}
            </>
          )}
          {info.blocked ? (
            <p>{labels[info.blocked]}</p>
          ) : (
            checkpoint &&
            available(checkpoint) && (
              <p>
                {messages.runtime} · {runtime}
                <br />
                {labels.warning}
              </p>
            )
          )}
        </>
      )}
      <div className="workbench-dialog-actions">
        <button className="secondary-button" type="button" disabled={busy} onClick={close}>
          {messages.errorDialogClose}
        </button>
        {session && checkpoint && (
          <button
            className="primary-button"
            type="button"
            disabled={busy || !!info?.blocked || !available(checkpoint)}
            onClick={() => void perform('replay')}
          >
            {pending === 'replay' ? labels.pending : labels.confirm}
          </button>
        )}
      </div>
    </dialog>
  );
}

function checkpointTrigger(item: SessionCheckpoint, labels: Labels) {
  if (item.trigger === 'session_complete') return labels.complete;
  if (item.trigger === 'subagent_start') return [labels.dispatch, item.agent_type].filter(Boolean).join(' · ');
  return item.trigger;
}

function available(item: SessionCheckpoint) {
  return item.status === 'ok' && !!item.git_ref;
}

// Ignore results from a previous directory, file, or checkpoint after navigation.
function usePreview<T>(
  checkpoint: CheckpointRef,
  path: string | undefined,
  load: (ref: CheckpointRef, path: string) => Promise<T>,
) {
  const [data, setData] = useState<T | null>();
  const reportError = useReportError();
  useEffect(() => {
    let cancelled = false;
    setData(undefined);
    if (path === undefined) return;
    load(checkpoint, path).then(
      result => {
        if (!cancelled) setData(result);
      },
      error => {
        if (!cancelled) {
          setData(null);
          reportError(error);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [checkpoint, path, load, reportError]);
  return data;
}

function Snapshot({ checkpoint, labels }: { checkpoint: SessionCheckpoint; labels: Labels }) {
  const [dir, setDir] = useState('');
  const [path, setPath] = useState<string>();
  const entries = usePreview(checkpoint, dir, window.executionBackend.listCheckpointFiles);
  const file = usePreview(checkpoint, path, window.executionBackend.readCheckpointFile);

  function navigate(directory: string) {
    setPath(undefined);
    setDir(directory);
  }

  return (
    <section className="traceback-preview" aria-label={labels.preview}>
      <header>
        {labels.preview} · /{path || dir}
      </header>
      <nav>
        {dir && (
          <button type="button" onClick={() => navigate(dir.split('/').slice(0, -1).join('/'))}>
            <ArrowUp />
            {labels.parent}
          </button>
        )}
        {entries === undefined && labels.loading}
        {entries?.length === 0 && labels.emptyFolder}
        {entries?.map(entry => (
          <button
            type="button"
            key={entry.path}
            title={entry.name}
            aria-pressed={entry.path === path}
            onClick={() =>
              entry.is_dir ? navigate(entry.path) : setPath(path === entry.path ? undefined : entry.path)
            }
          >
            {entry.is_dir ? <Folder /> : <FileText />}
            <span>{entry.name}</span>
          </button>
        ))}
      </nav>
      <pre tabIndex={0}>
        {!path || file === null
          ? labels.choose
          : file?.path !== path
            ? labels.loading
            : file.truncated
              ? labels.tooLarge
              : file.content || labels.emptyFile}
      </pre>
    </section>
  );
}
