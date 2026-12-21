import { useEffect, useRef, useState } from 'react';
import type { GitChangeRequest, GitPreview, GitSelection, WorkspaceVersions } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';
import { comparisonRows } from './comparisonRows';
import './gitChanges.css';

type Labels = Messages['versionPage'];
interface Props {
  id: string;
  versions: WorkspaceVersions;
  disabled: boolean;
  messages: Labels;
  update: (change: GitChangeRequest) => void;
  openFile: (path: string) => void;
  openLabel: string;
  selectCommit: (commit: string) => void;
  cancel: string;
  noNewline: string;
  stageAll: () => void;
}

export function Hunk({
  noNewline,
  text,
  label,
  apply,
  disabled,
  discard,
}: {
  noNewline: string;
  discard?: { label: string; run: () => void };
  text: string;
  label?: string;
  apply?: () => void;
  disabled?: boolean;
}) {
  const header = text.split('\n', 1)[0];
  const rows = comparisonRows(text);
  return (
    <section className="git-hunk">
      <div className="git-hunk-title">
        <code>{header}</code>
        {discard && (
          <button type="button" className="secondary-button" disabled={disabled} onClick={discard.run}>
            {discard.label}
          </button>
        )}
        {apply && (
          <button type="button" className="secondary-button" disabled={disabled} onClick={apply}>
            {label}
          </button>
        )}
      </div>
      {rows.map((row, i) => (
        <div className="git-pair" key={i}>
          {[row.before, row.after].map((line, side) => (
            <code key={side} data-sign={row.changed && line ? (side === 0 ? '-' : '+') : undefined}>
              <span>
                {line?.number} {row.changed && line ? (side === 0 ? '-' : '+') : ''}
              </span>
              {line?.text}
              {line?.noNewline && <small>{noNewline}</small>}
            </code>
          ))}
        </div>
      ))}
    </section>
  );
}

export function GitChanges({
  id,
  versions,
  messages: m,
  disabled,
  update,
  openFile,
  openLabel,
  selectCommit,
  stageAll,
  cancel,
  noNewline,
}: Props) {
  const confirmation = useRef<HTMLDialogElement>(null);
  const [discard, setDiscard] = useState<GitChangeRequest>();
  const [choice, select] = useState<GitSelection>();
  const reportError = useReportError();
  const options = [false, true].flatMap(staged =>
    versions.changes
      .filter(c => c.inWorkspace && (staged ? c.staged : c.unstaged))
      .map(c => ({ path: c.path, staged })),
  );
  const current =
    options.find(c => c.path === choice?.path && c.staged === choice.staged) ??
    options.find(c => c.path === choice?.path) ??
    options[0];
  const file = versions.changes.find(c => c.path === current?.path);
  const conflict = file?.conflict;
  const path = current?.path;
  const staged = current?.staged;
  const [loaded, setLoaded] = useState<{
    versions: WorkspaceVersions;
    path: string;
    staged: boolean;
    data: GitPreview | null;
  }>();
  useEffect(() => {
    if (conflict || path === undefined || staged === undefined) return;
    let active = true;
    void window.workbench
      .previewGitChange(id, { path, staged })
      .then(data => {
        if (active) setLoaded({ versions, path, staged, data });
      })
      .catch(error => {
        if (active) {
          setLoaded({ versions, path, staged, data: null });
          reportError(error);
        }
      });
    return () => {
      active = false;
    };
  }, [id, path, staged, versions, reportError, conflict]);
  const data =
    loaded?.versions === versions && loaded.path === path && loaded.staged === staged ? loaded.data : undefined;
  const action = staged ? m.unstageHunk : m.stageHunk;
  return (
    <>
      <dialog ref={confirmation} className="workbench-dialog" aria-label={m.discardHunk}>
        <h2>{m.discardHunk}</h2>
        <p>{discard?.path}</p>
        <p>{m.discardHelp}</p>
        <button type="button" className="secondary-button" onClick={() => confirmation.current?.close()}>
          {cancel}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled}
          onClick={() => {
            confirmation.current?.close();
            if (discard) update(discard);
          }}
        >
          {m.discardHunk}
        </button>
      </dialog>
      {[true, false].map(side => {
        const entries = versions.changes.filter(c => (side ? c.staged : c.unstaged));
        const label = side ? m.unstageFile : m.stageFile;
        return (
          <details key={String(side)} open className="git-group">
            <summary>
              {side ? m.staged : m.unstaged} <small>{entries.length}</small>
              {!side && (
                <button
                  type="button"
                  disabled={disabled || versions.changes.some(c => c.conflict) || !options.some(c => !c.staged)}
                  title={m.stageWorkspace}
                  aria-label={m.stageWorkspace}
                  onClick={e => {
                    e.preventDefault();
                    stageAll();
                  }}
                >
                  +
                </button>
              )}
            </summary>
            <ul className="sidebar-list git-files">
              {entries.map(c => (
                <li key={c.path} data-selected={c.path === path && side === staged}>
                  <button
                    type="button"
                    className="sidebar-row"
                    disabled={!c.inWorkspace || disabled}
                    onClick={() => select({ path: c.path, staged: side })}
                  >
                    <span className="workspace-glyph" aria-hidden="true">
                      {'\uea7b'}
                    </span>
                    <code className="sidebar-row-label" title={c.path}>
                      {c.path}
                    </code>
                    <small data-status={c.status?.[side ? 0 : 1]}>
                      {c.conflict ? m.conflict : c.status === '??' ? 'U' : (c.status?.[side ? 0 : 1] ?? m.modified)}
                    </small>
                  </button>
                  <button
                    type="button"
                    disabled={!c.inWorkspace || disabled || c.conflict}
                    title={label}
                    aria-label={label + ' ' + c.path}
                    onClick={() => update({ path: c.path, staged: side })}
                  >
                    {side ? '−' : '+'}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
      {versions.commits.length > 0 && (
        <details open className="git-recent">
          <summary>{m.commits}</summary>
          {versions.commits.slice(0, 6).map(c => (
            <button
              type="button"
              key={c.commit}
              title={c.subject}
              onClick={() => {
                selectCommit(c.commit);
              }}
            >
              <span>{c.subject}</span>
              <code>{c.commit.slice(0, 7)}</code>
            </button>
          ))}
        </details>
      )}
      {current && (
        <div className="git-preview" key={JSON.stringify(current)}>
          <div className="git-path">
            <code title={current.path}>{current.path}</code>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled || file?.status?.includes('D')}
              onClick={() => openFile(current.path.slice(versions.workspacePrefix?.length ?? 0))}
            >
              {openLabel}
            </button>
          </div>
          <div className="git-pair git-columns">
            <strong>{staged ? 'HEAD' : m.index}</strong>
            <strong>{staged ? m.index : m.workingTree}</strong>
          </div>
          <div className="git-patch">
            {conflict ? (
              <p>{m.conflictHelp}</p>
            ) : data === undefined ? (
              <p>{m.refreshing}</p>
            ) : data === null ? (
              <p>{m.noDiff}</p>
            ) : (
              data.hunks.map((text, hunk) => (
                <Hunk
                  key={hunk}
                  noNewline={noNewline}
                  text={text}
                  disabled={disabled}
                  discard={
                    !staged && data.partial
                      ? {
                          label: m.discardHunk,
                          run: () => {
                            setDiscard({ ...current, hunk, fingerprint: data.fingerprint, discard: true });
                            confirmation.current?.showModal();
                          },
                        }
                      : undefined
                  }
                  label={action}
                  apply={
                    data.partial
                      ? () => {
                          select(current);
                          update({ ...current, hunk, fingerprint: data.fingerprint });
                        }
                      : undefined
                  }
                />
              ))
            )}
          </div>
        </div>
      )}
    </>
  );
}
