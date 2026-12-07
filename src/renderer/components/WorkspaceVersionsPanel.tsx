import { useEffect, useId, useState } from 'react';
import type { Workspace, WorkspaceCommitResult, WorkspaceVersions } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { SidebarSection } from './SidebarFrame';

const SHORT_COMMIT_LENGTH = 12;

interface Props {
  workspace?: Workspace;
  checkout: (kind: 'branch' | 'tag' | 'commit', name: string) => Promise<void>;
  stage: () => Promise<void>;
  commit: (message: string, branch?: string, tag?: string) => Promise<WorkspaceCommitResult>;
  messages: Messages['versionPage'];
  refreshRequest: number;
}

export function WorkspaceVersionsPanel({
  workspace,
  checkout,
  stage,
  commit,
  messages,
  refreshRequest,
}: Props): JSX.Element {
  const [versions, setVersions] = useState<WorkspaceVersions | null>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState('');
  const [pending, setPending] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitBranch, setCommitBranch] = useState('');
  const [createTag, setCreateTag] = useState(false);
  const [tagName, setTagName] = useState('');
  const [commitError, setCommitError] = useState('');
  const [requiredField, setRequiredField] = useState<'message' | 'branch' | 'tag'>();
  const requiredErrorId = useId();
  useEffect(() => {
    if (!workspace || (workspace.kind === 'ssh' && !workspace.connected)) return;
    let current = true;
    setError('');
    setLoading(true);
    void window.workbench
      .listVersions(workspace.id)
      .then(result => {
        if (current) setVersions(result);
      })
      .catch(error => {
        if (current) {
          setVersions(undefined);
          setError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [workspace, refresh, refreshRequest]);

  const tagsByCommit = new Map<string, string[]>();
  for (const ref of versions?.refs ?? []) {
    if (ref.kind !== 'tag' || !ref.commit) continue;
    tagsByCommit.set(ref.commit, [...(tagsByCommit.get(ref.commit) ?? []), ref.name]);
  }
  const currentTags = versions?.commit && tagsByCommit.get(versions.commit)?.join(', ');
  const rows: Array<{
    title: string;
    items: Array<{ kind: 'branch' | 'tag' | 'commit'; name: string; subject?: string }>;
  }> = [
    { title: messages.branches, items: versions?.refs.filter(ref => ref.kind === 'branch') ?? [] },
    { title: messages.tags, items: versions?.refs.filter(ref => ref.kind === 'tag') ?? [] },
    {
      title: messages.commits,
      items:
        versions?.commits.map(({ commit, subject }) => ({
          kind: 'commit' as const,
          name: commit,
          subject,
        })) ?? [],
    },
  ];
  const checkoutTarget = rows.flatMap(row => row.items).find(item => item.kind + ':' + item.name === selected);
  const disabled = !workspace || (workspace.kind === 'ssh' && !workspace.connected) || pending || loading;
  const hasStaged = versions?.changes.some(change => change.staged);
  const hasUnstaged = versions?.changes.some(change => change.unstaged && change.inWorkspace);
  const canSubmit = !disabled && hasStaged;
  const missingFields = {
    message: !commitMessage.trim(),
    branch: !versions?.branch && !commitBranch.trim(),
    tag: createTag && !tagName.trim(),
  };
  const showRequiredError = (field: keyof typeof missingFields): boolean =>
    requiredField === field && missingFields[field];
  const writeGit = async (
    operation: () => Promise<void | WorkspaceCommitResult>,
    committing = false,
  ): Promise<void> => {
    setCommitError('');
    setPending(true);
    try {
      const result = await operation();
      if (committing) {
        setCommitMessage('');
        setCommitBranch('');
        setCreateTag(false);
        setTagName('');
        if (result?.tagError) setCommitError(messages.tagFailed + '\n' + result.tagError);
      }
    } catch (error) {
      setCommitError(error instanceof Error ? error.message : String(error));
    } finally {
      setRefresh(value => value + 1);
      setPending(false);
    }
  };
  return (
    <div className="versions-content" aria-busy={loading || pending}>
      {error && (
        <p className="sidebar-notice sidebar-error" role="alert">
          {error}
        </p>
      )}
      {loading && (
        <p className="sidebar-notice" role="status">
          {messages.refreshing}
        </p>
      )}
      {!workspace && <p className="sidebar-notice">{messages.empty}</p>}
      {workspace && versions === null && (
        <>
          <p className="sidebar-notice">{messages.noRepository}</p>
          <button
            className="primary-button sidebar-button"
            type="button"
            disabled={disabled}
            onClick={() => void writeGit(() => window.workbench.initWorkspaceGit(workspace.id))}
          >
            {messages.initGit}
          </button>
          {commitError && (
            <p className="sidebar-notice sidebar-error" role="alert">
              {commitError}
            </p>
          )}
        </>
      )}
      {versions && (
        <>
          <dl className="sidebar-notice version-current">
            <div>
              <dt>{messages.versionBranch}</dt>
              <dd>
                <strong>{versions.branch ?? messages.detachedHead}</strong>
              </dd>
            </div>
            {versions.commit && (
              <div>
                <dt>{messages.currentVersion}</dt>
                <dd title={versions.commit}>
                  {currentTags ? (
                    <strong>{currentTags}</strong>
                  ) : (
                    <code>{versions.commit.slice(0, SHORT_COMMIT_LENGTH)}</code>
                  )}
                </dd>
              </div>
            )}
          </dl>
          {!versions.commit && (
            <p className="sidebar-notice" role="status">
              {messages.noCurrentCommit}
            </p>
          )}
          <form
            noValidate
            onSubmit={event => {
              event.preventDefault();
              if (!canSubmit) return;
              const field = (['message', 'branch', 'tag'] as const).find(key => missingFields[key]);
              setRequiredField(field);
              if (field) {
                setCommitError('');
                const input = event.currentTarget.elements.namedItem(field);
                if (input instanceof HTMLElement) input.focus();
                return;
              }
              void writeGit(
                () =>
                  commit(
                    commitMessage,
                    versions.branch ? undefined : commitBranch.trim(),
                    createTag ? tagName.trim() : undefined,
                  ),
                true,
              );
            }}
          >
            <SidebarSection title={messages.commitVersion}>
              {versions.changes.length ? (
                <>
                  <p className="sidebar-notice">{messages.commitScope}</p>
                  <ul className="sidebar-list version-change-list">
                    {versions.changes.map(change => (
                      <li className="sidebar-row" key={change.path}>
                        <code className="sidebar-row-label" title={change.path}>
                          {change.path}
                        </code>{' '}
                        <small>
                          {[change.staged && messages.staged, change.unstaged && messages.unstaged]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="sidebar-notice">{messages.noChanges}</p>
              )}
              <button
                className="secondary-button sidebar-button version-stage-button"
                type="button"
                disabled={disabled || !hasUnstaged}
                onClick={() => void writeGit(stage)}
              >
                <span aria-hidden="true">+</span>
                {messages.stageWorkspace}
              </button>
              {!versions.branch && (
                <label className="sidebar-field">
                  <span className="sidebar-field-title">{messages.commitBranch}</span>
                  <input
                    className="sidebar-input"
                    name="branch"
                    required
                    aria-invalid={showRequiredError('branch') || undefined}
                    aria-describedby={showRequiredError('branch') ? requiredErrorId : undefined}
                    value={commitBranch}
                    disabled={disabled}
                    onChange={event => setCommitBranch(event.target.value)}
                  />
                </label>
              )}
              {showRequiredError('branch') && (
                <p id={requiredErrorId} className="sidebar-notice sidebar-error" role="alert">
                  {messages.commitBranchRequired}
                </p>
              )}
              <label className="sidebar-field">
                <span className="sidebar-field-title">{messages.commitMessage}</span>
                <textarea
                  className="sidebar-input"
                  name="message"
                  required
                  aria-invalid={showRequiredError('message') || undefined}
                  aria-describedby={showRequiredError('message') ? requiredErrorId : undefined}
                  rows={2}
                  maxLength={4096}
                  value={commitMessage}
                  disabled={disabled}
                  onChange={event => setCommitMessage(event.target.value)}
                />
              </label>
              {showRequiredError('message') && (
                <p id={requiredErrorId} className="sidebar-notice sidebar-error" role="alert">
                  {messages.commitMessageRequired}
                </p>
              )}
              <label className="sidebar-field run-config-check">
                <input
                  type="checkbox"
                  checked={createTag}
                  disabled={disabled}
                  onChange={event => setCreateTag(event.target.checked)}
                />
                <span className="sidebar-field-title">{messages.createTag}</span>
              </label>
              {createTag && (
                <label className="sidebar-field">
                  <span className="sidebar-field-title">{messages.tagName}</span>
                  <input
                    className="sidebar-input"
                    name="tag"
                    required
                    aria-invalid={showRequiredError('tag') || undefined}
                    aria-describedby={showRequiredError('tag') ? requiredErrorId : undefined}
                    placeholder="v1.0.0"
                    value={tagName}
                    disabled={disabled}
                    onChange={event => setTagName(event.target.value)}
                  />
                </label>
              )}
              {showRequiredError('tag') && (
                <p id={requiredErrorId} className="sidebar-notice sidebar-error" role="alert">
                  {messages.tagNameRequired}
                </p>
              )}
              <button className="primary-button sidebar-button" type="submit" disabled={!canSubmit}>
                {messages.commitVersion}
              </button>
              {commitError && (
                <p className="sidebar-notice sidebar-error" role="alert">
                  {commitError}
                </p>
              )}
            </SidebarSection>
          </form>
          {rows.some(row => row.items.length) && (
            <SidebarSection title={messages.checkoutVersion}>
              <div className="version-checkout-options">
                {rows
                  .filter(row => row.items.length)
                  .map(row => (
                    <SidebarSection key={row.title} title={row.title}>
                      <div className="version-ref-list">
                        {row.items.map(item => {
                          const value = item.kind + ':' + item.name;
                          const tags = item.kind === 'commit' && tagsByCommit.get(item.name)?.join(', ');
                          return (
                            <label className="sidebar-row version-ref-choice" key={value}>
                              <input
                                name="workflow-version"
                                type="radio"
                                checked={selected === value}
                                disabled={disabled}
                                onChange={() => setSelected(value)}
                              />
                              <span
                                className="sidebar-row-label"
                                title={[tags, item.name, item.subject].filter(Boolean).join(' · ')}
                              >
                                {item.kind === 'commit' ? (
                                  <>
                                    <code>{tags || item.name.slice(0, SHORT_COMMIT_LENGTH)}</code> {item.subject}
                                  </>
                                ) : (
                                  item.name
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </SidebarSection>
                  ))}
              </div>
              <button
                className="primary-button sidebar-button"
                type="button"
                disabled={disabled || !checkoutTarget}
                onClick={() => {
                  if (!checkoutTarget) return;
                  setError('');
                  setPending(true);
                  void checkout(checkoutTarget.kind, checkoutTarget.name)
                    .catch(error => setError(error instanceof Error ? error.message : String(error)))
                    .finally(() => setPending(false));
                }}
              >
                {messages.checkout}
              </button>
            </SidebarSection>
          )}
        </>
      )}
    </div>
  );
}
