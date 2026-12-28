import { useMemo, useState } from 'react';
import type { GitSelection, WorkspaceVersions } from '../../shared/workspace';
import type { Messages } from '../i18n';

const PAGE_SIZE = 100;

export function RemoteGitChanges({
  versions,
  messages: m,
  disabled,
  update,
  openFile,
}: {
  versions: WorkspaceVersions;
  messages: Messages['versionPage'];
  disabled: boolean;
  update: (change: GitSelection) => void;
  openFile?: (path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const matches = useMemo(() => {
    const term = query.toLowerCase();
    return term ? versions.changes.filter(c => c.path.toLowerCase().includes(term)) : versions.changes;
  }, [query, versions.changes]);
  const pages = Math.ceil(matches.length / PAGE_SIZE);
  const index = Math.max(0, Math.min(page, pages - 1));
  return (
    <>
      {(versions.changes.length > PAGE_SIZE || query) && (
        <div className="remote-change-filter">
          <input
            className="sidebar-input"
            type="search"
            aria-label={m.filterPath}
            placeholder={m.filterPath}
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setPage(0);
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
          <button
            type="button"
            className="secondary-button"
            aria-label={m.prevChanges}
            disabled={!index}
            onClick={() => setPage(index - 1)}
          >
            ‹
          </button>
          <small>
            {pages ? index + 1 : 0} / {pages}
          </small>
          <button
            type="button"
            className="secondary-button"
            aria-label={m.nextChanges}
            disabled={index + 1 >= pages}
            onClick={() => setPage(index + 1)}
          >
            ›
          </button>
        </div>
      )}
      <ul className="sidebar-list remote-git-files">
        {matches.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE).map(c => {
          const content = (
            <>
              <code className="sidebar-row-label" title={c.path}>
                {c.path}
              </code>
              <small>
                {c.conflict
                  ? m.conflict
                  : [c.staged && m.staged, c.unstaged && m.unstaged].filter(Boolean).join(' · ')}
              </small>
            </>
          );
          return (
            <li key={c.path}>
              {openFile ? (
                <button
                  type="button"
                  className="sidebar-row"
                  disabled={disabled || !c.inWorkspace || c.status?.endsWith('D') || c.path.endsWith('/')}
                  onClick={() => openFile(c.path.slice(versions.workspacePrefix?.length ?? 0))}
                >
                  {content}
                </button>
              ) : (
                <div className="sidebar-row">{content}</div>
              )}
              {[false, true].map(staged => {
                if (!(staged ? c.staged : c.unstaged)) return null;
                const label = staged ? m.unstageFile : m.stageFile;
                return (
                  <button
                    key={String(staged)}
                    type="button"
                    className="secondary-button"
                    disabled={disabled || !c.inWorkspace || c.conflict || c.path.endsWith('/')}
                    title={label}
                    aria-label={label + ' ' + c.path}
                    onClick={() => update({ path: c.path, staged })}
                  >
                    {staged ? '−' : '+'}
                  </button>
                );
              })}
            </li>
          );
        })}
      </ul>
    </>
  );
}
