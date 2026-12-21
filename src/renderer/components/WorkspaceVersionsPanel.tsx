import { useEffect, useRef, useState } from 'react';
import type {
  GitChangeRequest,
  Workspace,
  WorkspaceCommitResult,
  WorkspaceVersionKind,
  WorkspaceVersions,
} from '../../shared/workspace';
import type { SharedExperiment } from '../../shared/sharedExperiment';
import type { Messages } from '../i18n';
import { SharedExperimentsSection } from './SharedExperimentPanel';
import { useReportError } from './WorkbenchErrorDialog';
import { GitBranchActions } from './GitBranchActions';
import { GitChanges } from './GitChanges';
import { SidebarSection } from './SidebarFrame';

const SHORT_COMMIT_LENGTH = 12;

export interface VersionSummary {
  kind: WorkspaceVersionKind;
  name: string;
  label: string;
  source: string;
  commit?: string;
  subject?: string;
}

export type VersionSection = 'history' | 'experiments' | 'changes';

interface Props {
  section: VersionSection;
  setSection: (section: VersionSection) => void;
  initialized: () => Promise<void>;
  openFile: (path: string) => void;
  changesRequest?: number;
  workspace?: Workspace;
  checkout: (kind: WorkspaceVersionKind, name: string, remote?: string, expectedCommit?: string) => Promise<void>;
  pull: (remote: string, branch: string, head: string) => Promise<void>;
  applyChange: (change: GitChangeRequest, prefix?: string) => Promise<void>;
  stage: () => Promise<void>;
  commit: (message: string, branch?: string, tag?: string, snapshot?: string) => Promise<WorkspaceCommitResult>;
  messages: Messages['versionPage'];
  experimentMessages: Messages;
  checkingOut: boolean;
  openVersion: (version: VersionSummary) => void;
  openExperiment: (remote: string, record: SharedExperiment) => void;
}

export function WorkspaceVersionsPanel({
  section,
  setSection,
  initialized,
  openFile,
  changesRequest,
  workspace,
  checkout,
  pull,
  applyChange,
  stage,
  commit,
  messages,
  experimentMessages,
  checkingOut,
  openVersion,
  openExperiment,
}: Props): JSX.Element {
  const [versions, setVersions] = useState<WorkspaceVersions | null>();
  const [refresh, setRefresh] = useState(0);
  const saveDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (changesRequest) setRefresh(n => n + 1);
  }, [changesRequest]);
  const reportError = useReportError();
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState('');
  const [remoteCommit, setRemoteCommit] = useState('');
  const [selectedRemote, setSelectedRemote] = useState('');
  const [syncOperation, setSyncOperation] = useState<'fetch' | 'push' | 'pull'>();
  const [syncResult, setSyncResult] = useState<'fetch' | 'push' | 'pull'>();
  const [pending, setPending] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitBranch, setCommitBranch] = useState('');
  const [createTag, setCreateTag] = useState(false);
  const [tagName, setTagName] = useState('');
  const [requiredField, setRequiredField] = useState<'message' | 'branch' | 'tag'>();
  useEffect(() => {
    if (!workspace || (workspace.kind === 'ssh' && !workspace.connected)) return;
    let current = true;
    setLoading(true);
    void window.workbench
      .listVersions(workspace.id)
      .then(result => {
        if (current) setVersions(result);
      })
      .catch(error => {
        if (current) {
          setVersions(undefined);
          reportError(error);
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [workspace, refresh, reportError]);

  useEffect(() => {
    if (workspace?.kind !== 'local' || section !== 'changes' || loading || pending || checkingOut || syncOperation)
      return;
    const refreshLocal = () => {
      if (!document.querySelector('dialog[open]')) setRefresh(n => n + 1);
    };
    window.addEventListener('focus', refreshLocal);
    return () => window.removeEventListener('focus', refreshLocal);
  }, [workspace, section, loading, pending, checkingOut, syncOperation]);

  const tagsByCommit = new Map<string, string[]>();
  for (const ref of versions?.refs ?? []) {
    if (ref.kind !== 'tag' || !ref.commit) continue;
    tagsByCommit.set(ref.commit, [...(tagsByCommit.get(ref.commit) ?? []), ref.name]);
  }
  const currentTags = versions?.commit && tagsByCommit.get(versions.commit)?.join(', ');
  const remotes = versions?.remotes ?? [];
  const remote =
    remotes.find(item => item.name === selectedRemote) ?? remotes.find(item => item.name === 'origin') ?? remotes[0];
  const localTags = new Map(versions?.refs.filter(ref => ref.kind === 'tag').map(ref => [ref.name, ref.commit]));
  const matchingRemoteTags = new Set(
    remote?.refs
      .filter(ref => ref.kind === 'remote-tag' && localTags.has(ref.name) && localTags.get(ref.name) === ref.commit)
      .map(ref => ref.name),
  );
  const branches = versions?.refs.filter(ref => ref.kind === 'branch') ?? [];
  const rows: Array<{
    title: string;
    items: Array<{
      kind: WorkspaceVersionKind;
      name: string;
      commit?: string;
      subject?: string;
      committedAt?: string;
    }>;
  }> = [
    { title: messages.branches, items: branches.filter(ref => !ref.name.startsWith('experiments/')) },
    { title: messages.localExperiments, items: branches.filter(ref => ref.name.startsWith('experiments/')) },
    { title: messages.tags, items: versions?.refs.filter(ref => ref.kind === 'tag') ?? [] },
    {
      title: messages.remoteBranches,
      items: remote?.refs.filter(ref => ref.kind === 'remote-branch' && !ref.name.startsWith('experiments/')) ?? [],
    },
    {
      title: messages.remoteTags,
      items: remote?.refs.filter(ref => ref.kind === 'remote-tag' && !matchingRemoteTags.has(ref.name)) ?? [],
    },
    {
      title: messages.commits,
      items:
        versions?.commits.map(({ commit, subject, committedAt }) => ({
          committedAt,
          kind: 'commit' as const,
          name: commit,
          commit,
          subject,
        })) ?? [],
    },
  ];
  const itemLabel = (item: (typeof rows)[number]['items'][number]): string => {
    if (item.kind === 'remote-branch' || item.kind === 'remote-tag') return remote.name + '/' + item.name;
    if (item.kind === 'commit') return item.subject || item.name.slice(0, SHORT_COMMIT_LENGTH);
    return item.name;
  };
  const showCommit = (commit: string) => {
    const subject = versions?.commits.find(item => item.commit === commit)?.subject;
    setSelected('commit:' + commit);
    setSection('history');
    openVersion({
      kind: 'commit',
      name: commit,
      commit,
      subject,
      label: subject || commit.slice(0, SHORT_COMMIT_LENGTH),
      source: messages.commits,
    });
  };
  const selectedGroup = rows.find(row => row.items.some(item => item.kind + ':' + item.name === selected));
  const checkoutTarget = selectedGroup?.items.find(item => item.kind + ':' + item.name === selected);
  const currentBranchSelected = checkoutTarget?.kind === 'branch' && checkoutTarget.name === versions?.branch;
  const pushTarget =
    checkoutTarget?.kind === 'tag' ||
    (checkoutTarget?.kind === 'branch' && !checkoutTarget.name.startsWith('experiments/'))
      ? checkoutTarget
      : undefined;
  const disabled =
    !workspace ||
    (workspace.kind === 'ssh' && !workspace.connected) ||
    checkingOut ||
    pending ||
    loading ||
    Boolean(syncOperation);
  const teamRemote = workspace?.kind === 'local' ? remote : undefined;
  const activeSection = section === 'experiments' && !teamRemote ? 'history' : section;
  const sections = [
    { id: 'history', label: messages.history },
    ...(teamRemote ? [{ id: 'experiments' as const, label: experimentMessages.sharedExperiment.team }] : []),
    { id: 'changes', label: messages.changes },
  ] as const;
  const checkoutVersion = async (
    kind: WorkspaceVersionKind,
    name: string,
    remote?: string,
    expectedCommit?: string,
  ): Promise<void> => {
    setPending(true);
    try {
      await checkout(kind, name, remote, expectedCommit);
    } catch (error) {
      reportError(error);
    } finally {
      setPending(false);
    }
  };
  const hasStaged = versions?.changes.some(change => change.staged);
  const hasUnstaged = versions?.changes.some(change => change.unstaged && change.inWorkspace);
  const conflicted = versions?.changes.some(c => c.conflict);
  const canSubmit = !disabled && hasStaged && !conflicted;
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
    setPending(true);
    try {
      const result = await operation();
      if (committing) {
        saveDialog.current?.close();
        setCommitMessage('');
        setCommitBranch('');
        setCreateTag(false);
        setTagName('');
        if (result?.tagError) reportError(messages.tagFailed + '\n' + result.tagError);
      }
    } catch (error) {
      reportError(error);
    } finally {
      setRefresh(value => value + 1);
      setPending(false);
    }
  };
  const quickCommit = () => {
    if (!canSubmit) return;
    if (!versions?.branch || createTag || versions.changes.some(c => c.staged && !c.inWorkspace)) {
      saveDialog.current?.showModal();
    } else if (missingFields.message) {
      reportError(messages.commitMessageRequired);
    } else {
      void writeGit(() => commit(commitMessage, undefined, undefined, versions.stagedSnapshot), true);
    }
  };
  const sync = async (operation: 'fetch' | 'push' | 'pull', run: () => Promise<void>): Promise<void> => {
    setSyncOperation(operation);
    setSyncResult(undefined);
    try {
      await run();
      setSyncResult(operation);
    } catch (error) {
      reportError(
        error,
        operation === 'pull'
          ? messages.pull
          : operation === 'fetch'
            ? messages.fetchRemoteFailed
            : messages.pushVersionFailed,
      );
    } finally {
      setRefresh(value => value + 1);
      setSyncOperation(undefined);
    }
  };
  useEffect(() => {
    if (!syncResult) return;
    const timer = window.setTimeout(() => setSyncResult(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [syncResult]);
  const syncStatus = (operation: 'fetch' | 'push' | 'pull'): JSX.Element | undefined => {
    const fetching = operation === 'fetch';
    if (syncOperation === operation) {
      return (
        <p className="sidebar-notice" role="status">
          {operation === 'pull' ? messages.pull + '…' : fetching ? messages.fetchingRemote : messages.pushingVersion}
        </p>
      );
    }
    if (syncResult !== operation) return undefined;
    return (
      <p className="sidebar-notice" role="status">
        {operation === 'pull' ? messages.pulled : fetching ? messages.fetchedRemote : messages.pushedVersion}
      </p>
    );
  };
  const refreshVersions = (): void => {
    if (!workspace) return;
    if (teamRemote) void sync('fetch', () => window.workbench.fetchWorkspaceVersions(workspace.id, teamRemote.name));
    else setRefresh(value => value + 1);
  };
  return (
    <div
      className="versions-content"
      data-review={workspace?.kind === 'local' && activeSection === 'changes' && Boolean(versions)}
      aria-busy={loading || pending || Boolean(syncOperation)}
    >
      {!versions && activeSection === 'changes' && <h1>Git</h1>}
      {loading && !versions && (
        <p className="sidebar-notice" role="status">
          {messages.refreshing}
        </p>
      )}
      {!workspace && <p className="sidebar-notice">{messages.empty}</p>}
      {workspace && versions === undefined && !loading && (
        <button
          className="secondary-button sidebar-button"
          type="button"
          disabled={disabled}
          onClick={refreshVersions}
        >
          {messages.refresh}
        </button>
      )}
      {workspace && versions === null && (
        <>
          <p className="sidebar-notice">{messages.noRepository}</p>
          <button
            className="primary-button sidebar-button"
            type="button"
            disabled={disabled}
            onClick={() => {
              setSection('changes');
              void writeGit(async () => {
                await window.workbench.initWorkspaceGit(workspace.id);
                if (workspace.kind === 'ssh') await initialized();
              });
            }}
          >
            {messages.initGit}
          </button>
        </>
      )}
      {versions && (
        <>
          <div className="version-toolbar">
            <h1>Git</h1>
            {activeSection === 'changes' ? (
              <p className="git-head" title={versions.commit ?? undefined}>
                {versions.branch ?? messages.detachedHead}
                {versions.commit && <> · HEAD {versions.commit.slice(0, SHORT_COMMIT_LENGTH)}</>}
                {currentTags && <> · {currentTags}</>}
              </p>
            ) : (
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
            )}
            {!versions.commit && (
              <p className="sidebar-notice" role="status">
                {messages.noCurrentCommit}
              </p>
            )}
            {teamRemote && (
              <select
                className="sidebar-input"
                aria-label={messages.remoteName}
                value={teamRemote.name}
                disabled={disabled}
                onChange={event => {
                  setSelectedRemote(event.target.value);
                  setSelected('');
                  setSyncResult(undefined);
                }}
              >
                {remotes.map(({ name }) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            )}
            <button
              className="icon-button version-refresh"
              aria-label={teamRemote ? messages.fetchRemote : messages.refresh}
              title={teamRemote ? messages.fetchRemote : messages.refresh}
              type="button"
              disabled={disabled}
              onClick={refreshVersions}
            >
              <span
                className="workspace-glyph"
                aria-hidden="true"
                data-spinning={syncOperation === 'fetch' || loading}
              >
                {'\ueb37'}
              </span>
            </button>
          </div>
          <div className="version-views" role="group" aria-label={messages.views}>
            {sections.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={activeSection === id} onClick={() => setSection(id)}>
                {label}
                {id === 'changes' && versions.changes.length > 0 && (
                  <small aria-hidden="true">{versions.changes.length}</small>
                )}
              </button>
            ))}
          </div>
          {activeSection === 'changes' && workspace?.kind === 'local' && (
            <>
              <GitBranchActions
                versions={versions}
                remote={teamRemote}
                disabled={disabled}
                messages={messages}
                cancel={experimentMessages.cancel}
                refresh={() => setRefresh(n => n + 1)}
                switchBranch={(kind, name, sha) => void checkoutVersion(kind, name, undefined, sha)}
                sync={action => {
                  const { branch, commit: head } = versions;
                  if (!teamRemote || !branch || !head) return;
                  const remoteName = teamRemote.name;
                  void sync(action, async () => {
                    if (action === 'pull') return pull(remoteName, branch, head);
                    await window.workbench.pushWorkspaceVersion(workspace.id, remoteName, 'branch', branch, head);
                    await window.workbench
                      .fetchWorkspaceVersions(workspace.id, remoteName)
                      .catch(error => reportError(error, messages.fetchRemoteFailed));
                  });
                }}
              />
              {syncStatus('pull')}
              {syncStatus('push')}
            </>
          )}
          {syncStatus('fetch')}
          {activeSection === 'experiments' && workspace && teamRemote && (
            <SharedExperimentsSection
              key={teamRemote.name}
              workspace={workspace}
              remote={teamRemote.name}
              refresh={versions}
              disabled={disabled}
              messages={experimentMessages}
              openExperiment={record => openExperiment(teamRemote.name, record)}
            />
          )}
          {activeSection === 'changes' &&
            (versions.changes.length === 0 ? (
              <div className="version-changes">
                <p className="sidebar-notice">{messages.noChanges}</p>
                {workspace?.kind === 'local' && (
                  <div className="git-preview git-clean">
                    <h2>{messages.commits}</h2>
                    {versions.commits.map(item => (
                      <button type="button" key={item.commit} onClick={() => showCommit(item.commit)}>
                        <code>{item.commit.slice(0, 8)}</code>
                        <span>{item.subject}</span>
                        <small>{item.committedAt && new Date(item.committedAt).toLocaleDateString()}</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="version-changes">
                {workspace?.kind === 'local' ? (
                  <>
                    <textarea
                      className="git-message"
                      aria-label={messages.summary}
                      placeholder={messages.summary}
                      value={commitMessage}
                      disabled={pending}
                      onChange={event => setCommitMessage(event.target.value)}
                      onKeyDown={event => {
                        if (
                          (event.metaKey || event.ctrlKey) &&
                          event.key === 'Enter' &&
                          !event.nativeEvent.isComposing
                        ) {
                          event.preventDefault();
                          quickCommit();
                        }
                      }}
                    />
                    <div className="git-submit">
                      <button type="button" className="primary-button" disabled={!canSubmit} onClick={quickCommit}>
                        {messages.quickCommit}
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={disabled}
                        onClick={() => saveDialog.current?.showModal()}
                      >
                        {messages.saveVersion}
                      </button>
                    </div>
                    <GitChanges
                      id={workspace.id}
                      versions={versions}
                      disabled={disabled}
                      messages={messages}
                      update={change => void writeGit(() => applyChange(change, versions.workspacePrefix))}
                      openFile={openFile}
                      noNewline={experimentMessages.evidence.noNewline}
                      cancel={experimentMessages.cancel}
                      openLabel={experimentMessages.openFile}
                      stageAll={() => void writeGit(stage)}
                      selectCommit={showCommit}
                    />
                  </>
                ) : (
                  <>
                    <ul className="sidebar-list git-files">
                      {versions.changes.map(change => (
                        <li key={change.path}>
                          <button
                            type="button"
                            className="sidebar-row"
                            disabled={!change.inWorkspace || disabled}
                            onClick={() => openFile(change.path.slice(versions.workspacePrefix?.length ?? 0))}
                          >
                            <span className="workspace-glyph" aria-hidden="true">
                              {'\uea7b'}
                            </span>
                            <code className="sidebar-row-label" title={change.path}>
                              {change.path}
                            </code>
                            <small>
                              {[change.staged && messages.staged, change.unstaged && messages.modified]
                                .filter(Boolean)
                                .join(' · ')}
                            </small>
                          </button>
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={disabled}
                      onClick={() => saveDialog.current?.showModal()}
                    >
                      {messages.saveVersion}
                    </button>
                  </>
                )}
                <dialog
                  ref={saveDialog}
                  className="workbench-dialog git-save"
                  aria-label={messages.saveVersion}
                  onCancel={event => {
                    if (pending) event.preventDefault();
                  }}
                >
                  <form
                    noValidate
                    onSubmit={event => {
                      event.preventDefault();
                      if (!canSubmit) return;
                      const field = (['message', 'branch', 'tag'] as const).find(key => missingFields[key]);
                      setRequiredField(field);
                      if (field) {
                        const input = event.currentTarget.elements.namedItem(field);
                        if (input instanceof HTMLElement) input.focus();
                        const requiredMessage = {
                          message: messages.commitMessageRequired,
                          branch: messages.commitBranchRequired,
                          tag: messages.tagNameRequired,
                        };
                        reportError(requiredMessage[field]);
                        return;
                      }
                      void writeGit(
                        () =>
                          commit(
                            commitMessage,
                            versions.branch ? undefined : commitBranch.trim(),
                            createTag ? tagName.trim() : undefined,
                            versions.stagedSnapshot,
                          ),
                        true,
                      );
                    }}
                  >
                    <SidebarSection title={messages.saveVersion}>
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
                      <button
                        className="secondary-button sidebar-button version-stage-button"
                        type="button"
                        disabled={disabled || !hasUnstaged || conflicted}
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
                            value={commitBranch}
                            disabled={disabled}
                            onChange={event => setCommitBranch(event.target.value)}
                          />
                        </label>
                      )}
                      <label className="sidebar-field">
                        <span className="sidebar-field-title">{messages.commitMessage}</span>
                        <textarea
                          className="sidebar-input"
                          name="message"
                          required
                          aria-invalid={showRequiredError('message') || undefined}
                          rows={2}
                          maxLength={4096}
                          value={commitMessage}
                          disabled={disabled}
                          onChange={event => setCommitMessage(event.target.value)}
                        />
                      </label>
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
                            placeholder="v1.0.0"
                            value={tagName}
                            disabled={disabled}
                            onChange={event => setTagName(event.target.value)}
                          />
                        </label>
                      )}
                      <button className="primary-button sidebar-button" type="submit" disabled={!canSubmit}>
                        {messages.confirmSave}
                      </button>
                      <button
                        type="button"
                        className="secondary-button sidebar-button"
                        disabled={pending}
                        onClick={() => saveDialog.current?.close()}
                      >
                        {experimentMessages.cancel}
                      </button>
                    </SidebarSection>
                  </form>
                </dialog>
              </div>
            ))}
          {activeSection === 'history' &&
            (rows.some(row => row.items.length) || (workspace?.kind === 'local' && remote)) && (
              <section className="version-history" role="group" aria-label={messages.checkoutVersion}>
                <div className="version-checkout-options">
                  {rows
                    .filter(row => row.items.length)
                    .map(row => (
                      <details className="version-ref-group" key={row.title} open role="group" aria-label={row.title}>
                        <summary>
                          {row.title}
                          <small>{row.items.length}</small>
                        </summary>
                        <div className="version-ref-list">
                          {row.items.map(item => {
                            const value = item.kind + ':' + item.name;
                            const tags = item.kind === 'commit' && tagsByCommit.get(item.name)?.join(', ');
                            return (
                              <label className="sidebar-row version-ref-choice" key={value}>
                                <input
                                  name="workflow-version"
                                  type="radio"
                                  aria-label={
                                    item.kind === 'commit'
                                      ? [tags || item.name.slice(0, SHORT_COMMIT_LENGTH), item.subject]
                                          .filter(Boolean)
                                          .join(' ')
                                      : itemLabel(item)
                                  }
                                  checked={selected === value}
                                  disabled={disabled}
                                  onClick={() => {
                                    // A checked radio won't fire change when its detail tab was closed.
                                    if (item.kind === 'commit' && selected === value) showCommit(item.name);
                                  }}
                                  onChange={() => {
                                    if (item.kind === 'commit') showCommit(item.name);
                                    else setSelected(value);
                                    if (syncResult === 'push') setSyncResult(undefined);
                                  }}
                                />
                                <span className="workspace-glyph" aria-hidden="true">
                                  {item.kind === 'commit'
                                    ? '\ueafc'
                                    : item.kind.endsWith('tag')
                                      ? '\uea66'
                                      : '\uea68'}
                                </span>
                                <span
                                  className="sidebar-row-label"
                                  title={[tags, item.name, item.subject].filter(Boolean).join(' · ')}
                                >
                                  {item.kind === 'commit' ? (
                                    <>
                                      <span className="version-subject">
                                        {item.subject || item.name.slice(0, 12)}
                                      </span>
                                      <small className="version-commit-meta">
                                        <code>{item.name.slice(0, 8)}</code>
                                        {tags && <span>{tags}</span>}
                                        {item.committedAt && (
                                          <time dateTime={item.committedAt} title={item.committedAt}>
                                            {new Date(item.committedAt).toLocaleDateString()}
                                          </time>
                                        )}
                                      </small>
                                    </>
                                  ) : item.kind === 'remote-branch' || item.kind === 'remote-tag' ? (
                                    remote.name + '/' + item.name
                                  ) : (
                                    item.name
                                  )}
                                </span>
                                {((item.kind === 'branch' && item.name === versions.branch) ||
                                  (item.kind === 'tag' && item.commit === versions.commit)) && (
                                  <small className="version-current-marker" aria-hidden="true">
                                    {messages.currentMarker}
                                  </small>
                                )}
                                {item.kind === 'tag' && matchingRemoteTags.has(item.name) && (
                                  <small className="version-current-marker" aria-hidden="true">
                                    {remote.name}
                                  </small>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </details>
                    ))}
                </div>
                <div className="version-footer">
                  {checkoutTarget?.commit && (
                    <p className="sidebar-notice version-selected-commit">
                      {itemLabel(checkoutTarget)}{' '}
                      <code title={checkoutTarget.commit}>{checkoutTarget.commit.slice(0, SHORT_COMMIT_LENGTH)}</code>
                    </p>
                  )}
                  <div className="version-footer-actions">
                    <button
                      className="secondary-button sidebar-button"
                      type="button"
                      disabled={!checkoutTarget}
                      onClick={() => {
                        if (!checkoutTarget || !selectedGroup) return;
                        openVersion({
                          ...checkoutTarget,
                          label: itemLabel(checkoutTarget),
                          subject:
                            checkoutTarget.subject ??
                            versions.commits.find(commit => commit.commit === checkoutTarget.commit)?.subject,
                          source:
                            checkoutTarget.kind === 'tag' && matchingRemoteTags.has(checkoutTarget.name)
                              ? selectedGroup.title + ' · ' + remote.name
                              : selectedGroup.title,
                        });
                      }}
                    >
                      {messages.viewDetails}
                    </button>
                    {!currentBranchSelected && (
                      <button
                        className="primary-button sidebar-button"
                        type="button"
                        disabled={disabled || !checkoutTarget}
                        onClick={() => {
                          if (!checkoutTarget) return;
                          const fetched =
                            checkoutTarget.kind === 'remote-branch' || checkoutTarget.kind === 'remote-tag';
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
                    )}
                  </div>
                  {workspace?.kind === 'local' && remote && (
                    <details className="version-more">
                      <summary>{messages.more}</summary>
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
                            onChange={event => setRemoteCommit(event.target.value)}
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
                    </details>
                  )}
                </div>
              </section>
            )}
        </>
      )}
    </div>
  );
}
