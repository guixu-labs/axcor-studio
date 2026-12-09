import { useEffect, useId, useState } from 'react';
import type {
  Workspace,
  WorkspaceCommitResult,
  WorkspaceVersionKind,
  WorkspaceVersions,
} from '../../shared/workspace';
import type { Messages } from '../i18n';
import { SharedExperimentsSection } from './SharedExperimentPanel';
import { SidebarSection } from './SidebarFrame';

const SHORT_COMMIT_LENGTH = 12;

interface Props {
  workspace?: Workspace;
  checkout: (kind: WorkspaceVersionKind, name: string, remote?: string, expectedCommit?: string) => Promise<void>;
  stage: () => Promise<void>;
  commit: (message: string, branch?: string, tag?: string) => Promise<WorkspaceCommitResult>;
  messages: Messages['versionPage'];
  experimentMessages: Messages;
  refreshRequest: number;
  openInsight: (path: string) => void;
}

export function WorkspaceVersionsPanel({
  workspace,
  checkout,
  stage,
  commit,
  messages,
  experimentMessages,
  refreshRequest,
  openInsight,
}: Props): JSX.Element {
  const [versions, setVersions] = useState<WorkspaceVersions | null>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState('');
  const [remoteCommit, setRemoteCommit] = useState('');
  const [selectedRemote, setSelectedRemote] = useState('');
  const [syncOperation, setSyncOperation] = useState<'fetch' | 'push'>();
  const [syncResult, setSyncResult] = useState<{ operation: 'fetch' | 'push'; error?: string }>();
  const [checkoutError, setCheckoutError] = useState('');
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
  const remotes = versions?.remotes ?? [];
  const remote =
    remotes.find(item => item.name === selectedRemote) ?? remotes.find(item => item.name === 'origin') ?? remotes[0];
  const rows: Array<{
    title: string;
    items: Array<{ kind: WorkspaceVersionKind; name: string; commit?: string; subject?: string }>;
  }> = [
    { title: messages.branches, items: versions?.refs.filter(ref => ref.kind === 'branch') ?? [] },
    { title: messages.tags, items: versions?.refs.filter(ref => ref.kind === 'tag') ?? [] },
    {
      title: messages.remoteBranches,
      items: remote?.refs.filter(ref => ref.kind === 'remote-branch' && !ref.name.startsWith('experiments/')) ?? [],
    },
    { title: messages.remoteTags, items: remote?.refs.filter(ref => ref.kind === 'remote-tag') ?? [] },
    {
      title: messages.commits,
      items:
        versions?.commits.map(({ commit, subject }) => ({
          kind: 'commit' as const,
          name: commit,
          commit,
          subject,
        })) ?? [],
    },
  ];
  const checkoutTarget = rows.flatMap(row => row.items).find(item => item.kind + ':' + item.name === selected);
  const pushTarget =
    checkoutTarget?.kind === 'tag' ||
    (checkoutTarget?.kind === 'branch' && !checkoutTarget.name.startsWith('experiments/'))
      ? checkoutTarget
      : undefined;
  const disabled =
    !workspace || (workspace.kind === 'ssh' && !workspace.connected) || pending || loading || Boolean(syncOperation);
  const checkoutVersion = async (
    kind: WorkspaceVersionKind,
    name: string,
    remote?: string,
    expectedCommit?: string,
  ): Promise<void> => {
    setCheckoutError('');
    setPending(true);
    try {
      await checkout(kind, name, remote, expectedCommit);
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  };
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
  const sync = async (operation: 'fetch' | 'push', run: () => Promise<void>): Promise<void> => {
    setSyncOperation(operation);
    setSyncResult(undefined);
    try {
      await run();
      setSyncResult({ operation });
      setRefresh(value => value + 1);
    } catch (error) {
      setSyncResult({ operation, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setSyncOperation(undefined);
    }
  };
  const syncStatus = (operation: 'fetch' | 'push'): JSX.Element | undefined => {
    const fetching = operation === 'fetch';
    if (syncOperation === operation) {
      return (
        <p className="sidebar-notice" role="status">
          {fetching ? messages.fetchingRemote : messages.pushingVersion}
        </p>
      );
    }
    if (syncResult?.operation !== operation) return undefined;
    if (syncResult.error) {
      return (
        <p className="sidebar-notice sidebar-error" role="alert">
          {fetching ? messages.fetchRemoteFailed : messages.pushVersionFailed}
          {'\n'}
          {syncResult.error}
        </p>
      );
    }
    return (
      <p className="sidebar-notice" role="status">
        {fetching ? messages.fetchedRemote : messages.pushedVersion}
      </p>
    );
  };
  return (
    <div className="versions-content" aria-busy={loading || pending || Boolean(syncOperation)}>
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
          {workspace?.kind === 'local' && remote && (
            <SidebarSection title={messages.remoteSync}>
              <label className="sidebar-field">
                <span className="sidebar-field-title">{messages.remoteName}</span>
                <select
                  className="sidebar-input"
                  value={remote.name}
                  disabled={disabled}
                  onChange={event => {
                    setSelectedRemote(event.target.value);
                    setSelected('');
                    setSyncResult(undefined);
                    setCheckoutError('');
                  }}
                >
                  {remotes.map(({ name }) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <button
                className="secondary-button sidebar-button"
                type="button"
                disabled={disabled}
                onClick={() =>
                  void sync('fetch', () => window.workbench.fetchWorkspaceVersions(workspace.id, remote.name))
                }
              >
                {messages.fetchRemote}
              </button>
              {syncStatus('fetch')}
            </SidebarSection>
          )}
          {workspace?.kind === 'local' && remote && (
            <SharedExperimentsSection
              key={remote.name}
              workspace={workspace}
              remote={remote.name}
              refresh={versions}
              disabled={disabled}
              messages={experimentMessages}
              openInsight={openInsight}
              checkout={(id, tip) => checkout('shared-experiment', id, remote.name, tip)}
            />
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
          {(rows.some(row => row.items.length) || (workspace?.kind === 'local' && remote)) && (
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
                                onChange={() => {
                                  setSelected(value);
                                  setCheckoutError('');
                                  if (syncResult?.operation === 'push') setSyncResult(undefined);
                                }}
                              />
                              <span
                                className="sidebar-row-label"
                                title={[tags, item.name, item.subject].filter(Boolean).join(' · ')}
                              >
                                {item.kind === 'commit' ? (
                                  <>
                                    <code>{tags || item.name.slice(0, SHORT_COMMIT_LENGTH)}</code> {item.subject}
                                  </>
                                ) : item.kind === 'remote-branch' || item.kind === 'remote-tag' ? (
                                  remote.name + '/' + item.name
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
              {checkoutTarget?.commit && (
                <p className="sidebar-notice version-selected-commit">
                  {messages.selectedCommit} <code>{checkoutTarget.commit}</code>
                </p>
              )}
              <button
                className="primary-button sidebar-button"
                type="button"
                disabled={disabled || !checkoutTarget}
                onClick={() => {
                  if (!checkoutTarget) return;
                  const fetched = checkoutTarget.kind === 'remote-branch' || checkoutTarget.kind === 'remote-tag';
                  void checkoutVersion(
                    checkoutTarget.kind,
                    checkoutTarget.name,
                    fetched ? remote.name : undefined,
                    fetched ? checkoutTarget.commit : undefined,
                  );
                }}
              >
                {messages.checkout}
              </button>
              {workspace?.kind === 'local' && remote && (
                <form
                  onSubmit={event => {
                    event.preventDefault();
                    void checkoutVersion('remote-commit', remoteCommit.trim().toLowerCase(), remote.name);
                  }}
                >
                  <label className="sidebar-field">
                    <span className="sidebar-field-title">{messages.remoteCommitSha}</span>
                    <input
                      className="sidebar-input"
                      value={remoteCommit}
                      maxLength={64}
                      disabled={disabled}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={event => {
                        setRemoteCommit(event.target.value);
                        setCheckoutError('');
                      }}
                    />
                  </label>
                  <button
                    className="secondary-button sidebar-button"
                    type="submit"
                    disabled={disabled || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(remoteCommit.trim())}
                  >
                    {messages.checkoutRemoteCommit}
                  </button>
                </form>
              )}
              {checkoutError && (
                <p className="sidebar-notice sidebar-error" role="alert">
                  {checkoutError}
                </p>
              )}
              {workspace?.kind === 'local' && remote && (
                <>
                  <button
                    className="secondary-button sidebar-button version-push-button"
                    type="button"
                    disabled={disabled || !pushTarget}
                    title={messages.pushVersionTo(remote.name)}
                    onClick={() => {
                      if (pushTarget?.kind !== 'branch' && pushTarget?.kind !== 'tag') return;
                      const { kind, name } = pushTarget;
                      void sync('push', () =>
                        window.workbench.pushWorkspaceVersion(workspace.id, remote.name, kind, name),
                      );
                    }}
                  >
                    {messages.pushVersion}
                  </button>
                  {syncStatus('push')}
                </>
              )}
            </SidebarSection>
          )}
        </>
      )}
    </div>
  );
}
