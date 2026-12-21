import { useRef, useState } from 'react';
import type { WorkspaceVersions } from '../../shared/workspace';
import type { Messages } from '../i18n';

interface Props {
  versions: WorkspaceVersions;
  remote?: NonNullable<WorkspaceVersions['remotes']>[number];
  disabled: boolean;
  messages: Messages['versionPage'];
  cancel: string;
  switchBranch: (kind: 'branch' | 'new-branch', name: string, sha: string) => void;
  sync: (action: 'pull' | 'push') => void;
  refresh: () => void;
}

export function GitBranchActions({
  versions,
  remote,
  disabled,
  messages: m,
  cancel,
  switchBranch,
  sync,
  refresh,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<'switch' | 'push' | 'pull'>('switch');
  const [query, setQuery] = useState('');
  const show = (next: typeof action) => {
    setQuery('');
    setAction(next);
    dialog.current?.showModal();
  };
  const { branch, commit } = versions;
  const localBranches = versions.refs.filter(ref => ref.kind === 'branch' && !ref.name.startsWith('experiments/'));
  const target =
    remote && branch && commit && !branch.startsWith('experiments/') ? remote.name + '/' + branch : undefined;
  const title = action === 'switch' ? m.switchBranch : action === 'pull' ? m.pull : m.push;
  return (
    <div className="git-branch-actions">
      <button type="button" disabled={disabled} onClick={() => show('switch')}>
        {m.switchBranch}
      </button>
      {remote && (
        <button type="button" disabled={disabled} onClick={refresh}>
          {m.refresh}
        </button>
      )}
      {target && (
        <>
          <button
            type="button"
            title={target}
            disabled={disabled || Boolean(versions.changes.length)}
            onClick={() => show('pull')}
          >
            {m.pull} ↓ {remote?.behind ?? '–'}
          </button>
          <button type="button" title={target} disabled={disabled} onClick={() => show('push')}>
            {m.push} ↑ {remote?.ahead ?? '–'}
          </button>
        </>
      )}
      <dialog className="workbench-dialog git-branch-dialog" ref={dialog} aria-label={title}>
        <h2>{title}</h2>
        {action === 'switch' ? (
          <>
            <p>{m.worktreeHelp}</p>
            <input
              className="sidebar-input"
              aria-label={m.branchSearch}
              placeholder={m.branchSearch}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            <button
              className="secondary-button"
              disabled={!commit || !query.trim() || localBranches.some(b => b.name === query.trim())}
              onClick={() => {
                dialog.current?.close();
                if (commit) switchBranch('new-branch', query.trim(), commit);
              }}
            >
              {m.createBranch}
            </button>
            <div className="git-branch-list">
              {localBranches
                .filter(b => b.name.toLowerCase().includes(query.toLowerCase()))
                .map(b => (
                  <button
                    key={b.name}
                    disabled={b.name === branch}
                    onClick={() => {
                      dialog.current?.close();
                      if (b.commit) switchBranch('branch', b.name, b.commit);
                    }}
                  >
                    {b.name}
                    <code>{b.name === branch ? m.currentMarker : b.commit?.slice(0, 8)}</code>
                  </button>
                ))}
            </div>
          </>
        ) : (
          <>
            <p>{action === 'pull' ? m.pullHelp : m.pushHelp}</p>
            <code>
              {branch} {action === 'pull' ? '←' : '→'} {target}
            </code>
            <p>HEAD {commit?.slice(0, 12)}</p>
            <button
              type="button"
              className="primary-button"
              disabled={disabled}
              onClick={() => {
                dialog.current?.close();
                sync(action);
              }}
            >
              {title}
            </button>
          </>
        )}
        <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>
          {cancel}
        </button>
      </dialog>
    </div>
  );
}
