import { ArrowUp, Pause, Play, Stop, TerminalWindow } from '@phosphor-icons/react';
import { SessionHandoff, sessionName, useSessionHandoff } from './SessionHandoff';
import { SessionTraceback } from './SessionTraceback';
import { RuntimeIcon } from './RuntimeIcon';
import { ScoreExplanation } from './ExperimentScore';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { WorkflowScore } from '../../shared/workflowScore';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { RUNTIMES, type Run, type RunEvent, type WorkflowVersion } from '../../shared/protocol';
import { eventPayloadRecord as asRecord, isTerminalRun } from '../../shared/run';
import { useReportError } from './WorkbenchErrorDialog';
import type { Messages } from '../i18n';
import { RunEvidenceActions, useRunEvidence } from './EvidencePanel';
import { RunGraph } from './RunGraph';
import { RunLog } from './RunLog';
import { RunSubagentTopology } from './RunSubagentTopology';
import type { WorkflowProgress } from '../../shared/executionBackendIpc';

interface ScoreMember {
  memberId: string;
  sessionId: string | null;
}
interface RunDetailProps {
  submittedPrompt?: string;
  insightReady: boolean;
  onEvaluate?: (
    onProgress: (progress: WorkflowProgress) => void,
    refresh: boolean,
  ) => Promise<{ score?: WorkflowScore; members?: ScoreMember[] } | undefined>;
  onOpenScore?: (member?: string) => void;
  active: boolean;
  run: Run;
  events: RunEvent[];
  allowSave?: boolean;
  onExperiment: (record: LocalExperiment, artifacts?: boolean) => void;
  evidenceActive?: boolean;
  onStop: () => Promise<void>;
  onOpenInsight?: () => void;
  offline?: boolean;
  openingInsight?: boolean;
  runs: Run[];
  onPlugins: () => void;
  onDocument?: (path: string) => void;
  settingsOpen: boolean;
  onOpenSession: (id: string) => void;
  onSetPaused: (paused: boolean) => Promise<void>;
  onSendReply: (text: string) => Promise<void>;
  messages: Messages;
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function latestContext(events: RunEvent[], windowSize?: number) {
  let latest:
    | {
        used: number;
        segments: Array<{ key: 'input' | 'output' | 'cacheRead' | 'cacheWrite'; count: number | undefined }>;
      }
    | undefined;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.type !== 'context_usage' && event.type !== 'step_finish' && event.type !== 'main_context') continue;
    const data = asRecord(event.payload);
    windowSize ||=
      tokenCount(data?.max_tokens) ||
      Math.max(
        0,
        ...Object.values(asRecord(data?.modelUsage) ?? {}).map(
          value => tokenCount(asRecord(value)?.contextWindow) ?? 0,
        ),
      );
    if (latest) {
      if (windowSize) break;
      continue;
    }
    if (event.type === 'main_context') {
      const used = tokenCount(data?.current_tokens);
      if (used !== undefined) latest = { used, segments: [] };
      if (latest && windowSize) break;
      continue;
    }
    const usage = asRecord(data?.context_usage);
    if (!usage) continue;
    const segments = [
      { key: 'input' as const, count: tokenCount(usage.input_tokens) },
      { key: 'output' as const, count: tokenCount(usage.output_tokens) },
      { key: 'cacheRead' as const, count: tokenCount(usage.cache_read_input_tokens) },
      {
        key: 'cacheWrite' as const,
        count: tokenCount(usage.cache_creation_input_tokens ?? usage.cache_write_input_tokens),
      },
    ];
    if (!segments.some(segment => segment.count !== undefined)) continue;
    latest = { used: segments.reduce((sum, segment) => sum + (segment.count ?? 0), 0), segments };
    if (windowSize) break;
  }
  return latest && { ...latest, window: windowSize };
}

function RunElapsed({ run, label }: { run: Run; label: string }): JSX.Element | null {
  const [live, setLive] = useState<number>();
  const latestSample = useRef(run.elapsedSeconds);
  const hasSample = run.elapsedSeconds !== undefined;
  useEffect(() => {
    latestSample.current = run.elapsedSeconds;
  }, [run.elapsedSeconds]);
  useEffect(() => {
    if (run.status !== 'running') return;
    const started = Date.parse(run.createdAt);
    const elapsed = latestSample.current ?? (Number.isFinite(started) ? (Date.now() - started) / 1000 : 0);
    const origin = performance.now() - Math.max(0, elapsed) * 1000;
    let timeout: ReturnType<typeof setTimeout>;
    const tick = (): void => {
      const milliseconds = performance.now() - origin;
      setLive(Math.floor(milliseconds / 1000));
      timeout = setTimeout(tick, 1000 - (milliseconds % 1000));
    };
    tick();
    return () => clearTimeout(timeout);
  }, [run.status, run.createdAt, hasSample]);

  const duration = (Date.parse(run.updatedAt) - Date.parse(run.createdAt)) / 1000;
  const elapsed =
    run.status === 'running'
      ? (live ?? run.elapsedSeconds)
      : (run.elapsedSeconds ?? (Number.isFinite(duration) && duration > 0 ? duration : live));
  if (elapsed === undefined) return null;
  const seconds = Math.max(0, Math.floor(elapsed));
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0'))
    .join(':');
  return (
    <time className="run-elapsed" dateTime={'PT' + seconds + 'S'} title={label} aria-label={label + ' ' + time}>
      {time}
    </time>
  );
}

function RunOverviewPath({ label, value }: { label: string; value: string }): JSX.Element {
  const segments = value.split(/(?<=[/\\])/);
  return (
    <div className="run-overview-version-field">
      <dt>{label}</dt>
      <dd>
        <code className="run-overview-path" title={value}>
          {segments.map((segment, index) => (
            <Fragment key={index}>
              {index > 0 && <wbr />}
              {segment}
            </Fragment>
          ))}
        </code>
      </dd>
    </div>
  );
}

function RunVersion({ version, labels }: { version?: WorkflowVersion; labels: Messages['runDetail'] }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const state = {
    commit: labels.versionCommitted,
    draft: labels.versionDraft,
    unverified: labels.versionUnverified,
  };
  const commit = version?.commit;
  return (
    <>
      <div className="run-overview-version">
        <dt>{version?.baseCommit && commit ? labels.inputSnapshot : labels.workflowVersion}</dt>
        <dd className="run-overview-version-value">
          {commit ? (
            <code title={commit}>{version?.tags?.join(', ') || commit.slice(0, 12)}</code>
          ) : version ? (
            state[version.kind]
          ) : (
            labels.versionUnrecorded
          )}
          {commit && (
            <button
              className="secondary-button"
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(commit).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
            >
              {copied ? labels.versionCommitCopied : labels.versionCopyCommit}
            </button>
          )}
        </dd>
        {version?.reason && <dd className="run-overview-version-note">{version.reason}</dd>}
      </div>
      {version?.sourceDirectory && (
        <RunOverviewPath label={labels.versionSourceDirectory} value={version.sourceDirectory} />
      )}
      {version?.path && <RunOverviewPath label={labels.versionSource} value={version.path} />}
      {version?.baseCommit && (
        <div className="run-overview-version-field">
          <dt>{labels.versionBaseCommit}</dt>
          <dd>
            <code>{version.baseCommit}</code>
          </dd>
        </div>
      )}
      {version?.executionDirectory && (
        <RunOverviewPath label={labels.versionExecutionDirectory} value={version.executionDirectory} />
      )}
      {version?.dependencies && (
        <div className="run-overview-version-field">
          <dt>{labels.versionDependencies}</dt>
          <dd>
            <details>
              <summary aria-label={labels.versionDependencies}>{version.dependencies.length}</summary>
              <ul>
                {version.dependencies.map(({ repository, path, commit }) => (
                  <li key={JSON.stringify([repository, path, commit])}>
                    {repository && <span>{repository} </span>}
                    <code>{commit ? `${commit}:${path}` : path}</code>
                  </li>
                ))}
              </ul>
            </details>
          </dd>
        </div>
      )}
    </>
  );
}

export function RunDetail({
  submittedPrompt,
  insightReady,
  active,
  run,
  events,
  allowSave,
  evidenceActive,
  onExperiment,
  onStop,
  onOpenInsight,
  onEvaluate,
  onOpenScore,
  runs,
  onPlugins,
  onDocument,
  settingsOpen,
  onOpenSession,
  onSetPaused,
  onSendReply,
  offline,
  openingInsight,
  messages,
}: RunDetailProps): JSX.Element {
  const [progress, setProgress] = useState<WorkflowProgress>();
  const [incomplete, setIncomplete] = useState(false);
  const [score, setScore] = useState<WorkflowScore>();
  const [rule, setRule] = useState<number | null>();
  const [members, setMembers] = useState<ScoreMember[]>([]);
  const wasActive = useRef(active);
  const returning = useRef(false);
  const copy = messages.workflowScore;
  function openScore() {
    returning.current = true;
    onOpenScore?.();
  }
  async function evaluate(refresh: boolean) {
    if (!onEvaluate || progress) return;
    setProgress({ stage: refresh ? 'score' : 'export' });
    try {
      if (!refresh && allowSave && !report && !(await saveExperiment())) return;
      const result = await onEvaluate(setProgress, refresh);
      if (!result) return;
      if (result.members) setMembers(result.members);
      setIncomplete(!result.score);
      if (!result.score) return;
      setScore(result.score);
      if (result.score.review === 'none') setRule(result.score.total);
      if (!refresh) openScore();
    } finally {
      setProgress(undefined);
    }
  }
  useEffect(() => {
    if (active && !wasActive.current && returning.current) {
      returning.current = false;
      void evaluate(true);
    }
    wasActive.current = active;
  });
  const labels = messages.runDetail;
  const reportError = useReportError();
  const stopDialog = useRef<HTMLDialogElement>(null);
  const [hasGraph, setHasGraph] = useState(false);
  const [overview, setOverview] = useState(false);
  const [reply, setReply] = useState('');
  const [sessionActionPending, setSessionActionPending] = useState(false);
  const isSession = run.runtimeId === 'session';
  const [showHandoff, setShowHandoff] = useState(false);
  const available = isSession && !offline;
  const handoff = useSessionHandoff(run, available && active && !settingsOpen, showHandoff, labels.handoff, runs);
  const title = isSession ? sessionName(run, labels.handoff) || labels.mainAgent : run.workflowId;
  const handoffOpen = available && showHandoff;
  const traceback = run.traceback;
  const [sessionRuntime, setSessionRuntime] = useState<string>();
  useEffect(() => {
    if (!isSession || offline) return;
    let cancelled = false;
    void window.executionBackend
      .getSessionRuntime(run.id)
      .then(value => {
        if (!cancelled) setSessionRuntime(value);
      })
      .catch(() => {
        /* Runtime metadata is optional on older Controllers. */
      });
    return () => {
      cancelled = true;
    };
  }, [isSession, offline, run.id]);
  const isPaused = run.status === 'paused';
  const { report, saveExperiment, canSave, saving, retryExperiment } = useRunEvidence(run, evidenceActive);
  const awaitingEnd = isSession && report?.state === 'awaiting-end';
  const stopLabel = awaitingEnd ? messages.evidence.endSession : labels.stop;
  const stopDisabled = (isTerminalRun(run) && !awaitingEnd) || report?.sessionEnded;
  const canReply = isSession && !report?.sessionEnded && run.status !== 'failed' && run.status !== 'cancelled';
  const canSetPaused = isSession && (run.status === 'running' || isPaused);
  const stopButton = (
    <button
      className="secondary-button stop-run-button"
      type="button"
      title={awaitingEnd ? messages.evidence.awaitingEnd : undefined}
      disabled={offline || stopDisabled || sessionActionPending}
      onClick={() => stopDialog.current?.showModal()}
    >
      {isSession && <Stop weight="fill" />} {stopLabel}
    </button>
  );
  const performSessionAction = async (action: () => Promise<void>): Promise<void> => {
    if (sessionActionPending) return;
    setSessionActionPending(true);
    try {
      await action();
    } catch (error) {
      reportError(error);
    } finally {
      setSessionActionPending(false);
    }
  };
  const context = useMemo(
    () => (run.runtimeId === 'session' ? latestContext(events, run.contextWindow) : undefined),
    [events, run.contextWindow, run.runtimeId],
  );
  const createdAt = run.createdAt ? new Date(run.createdAt) : null;
  const runtimeLabel = RUNTIMES.find(runtime => runtime.id === run.runtimeId)?.label ?? run.runtimeId;
  const windowSize = context?.window;
  const sendReply = () => {
    void performSessionAction(async () => {
      await onSendReply(reply.trim());
      setReply('');
    });
  };
  const tokens = context?.used ?? 0;
  const percent = (count: number): string =>
    windowSize ? (count / windowSize).toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 }) : '';
  const barTotal = Math.max(tokens, windowSize ?? 0);
  const free = windowSize ? Math.max(windowSize - tokens, 0) : undefined;
  return (
    <section className="run-detail run-console" data-session={isSession} data-run-id={run.id}>
      <header className="run-detail-header">
        <div className="run-detail-title">
          <h1 title={title}>{title}</h1>
          <span className={'status-badge status-' + run.status}>
            <i aria-hidden="true" />
            {labels.status[run.status]}
          </span>
          <RunElapsed run={run} label={labels.elapsed} />
        </div>
        <div className="run-actions">
          {hasGraph && (
            <button
              type="button"
              className="secondary-button"
              aria-expanded={overview}
              onClick={() => setOverview(value => !value)}
            >
              {labels.overview}
            </button>
          )}
          {(report?.state !== 'collecting' || isTerminalRun(run) || report.sessionEnded) && (
            <RunEvidenceActions
              key={run.createdAt}
              report={report}
              messages={messages}
              onExperiment={onExperiment}
              onRetry={retryExperiment}
            />
          )}
          {allowSave && canSave && (isSession || isTerminalRun(run)) && (
            <button
              type="button"
              className="secondary-button"
              disabled={offline || saving || !!progress}
              onClick={() => void saveExperiment()}
            >
              {saving ? messages.evidence.experimentSaving : messages.evidence.saveExperiment}
            </button>
          )}
          {onEvaluate && run.graphRun && isTerminalRun(run) && (
            <button
              className="secondary-button"
              type="button"
              disabled={!!progress || offline || saving}
              aria-live="polite"
              onClick={() => {
                void evaluate(false);
              }}
            >
              {progress
                ? messages.workflowProgress[progress.stage] +
                  (progress.total ? ' ' + progress.done + '/' + progress.total : '')
                : messages.workflowEvaluation}
            </button>
          )}
          {onOpenInsight && (
            <button className="secondary-button" type="button" disabled={openingInsight} onClick={onOpenInsight}>
              {openingInsight ? messages.insightHint : messages.openInInsight}
            </button>
          )}
          {(!isSession || awaitingEnd || (canReply && !stopDisabled)) && stopButton}
        </div>
        {(score || incomplete) && (
          <section className="workflow-score" aria-label={copy.summary}>
            {incomplete && <strong>{copy.incomplete}</strong>}
            {score && (
              <>
                <strong>
                  {score.config.memberCount ? copy.memberMean : copy.total} {score.total ?? copy.unavailable}
                </strong>
                <span>
                  {copy.rule} {rule ?? copy.unavailable}
                </span>
                <span>
                  {copy.review} {copy[score.review]} {score.reviewer}
                </span>
                <span>
                  {copy.execution} {labels.status[run.status]}
                </span>
                <button type="button" className="secondary-button" disabled={!!progress} onClick={openScore}>
                  {copy.card}
                </button>
              </>
            )}
            {score && <ScoreExplanation score={score} messages={messages} />}
            {members.map(
              ({ memberId, sessionId }) =>
                sessionId && (
                  <button
                    key={memberId}
                    type="button"
                    className="secondary-button"
                    disabled={!!progress}
                    onClick={() => onOpenScore?.(sessionId)}
                  >
                    {copy.member} {memberId}
                  </button>
                ),
            )}
            {score && (
              <div>
                {score.dimensions.map((d, i) => (
                  <span key={d.id}>
                    {copy.names[i]} {d.score ?? d.reason ?? (d.status === 'error' ? copy.error : copy.notApplicable)}
                  </span>
                ))}
              </div>
            )}
          </section>
        )}
      </header>
      <div
        className="run-detail-body"
        data-monitor={hasGraph}
        onKeyDown={event => {
          if (event.key === 'Escape') setOverview(false);
        }}
      >
        {!isSession ? (
          <RunGraph onReady={setHasGraph} run={run} active={active && !offline} messages={messages} events={events} />
        ) : (
          <RunLog
            session={{ run, submittedPrompt, canReadPrompt: active && !offline && insightReady }}
            runtime={sessionRuntime}
            events={events}
            messages={messages}
            notice={
              available &&
              !handoff.failed &&
              handoff.next && (
                <div className="handoff-notice">
                  {labels.handoff.complete}
                  <button type="button" onClick={() => handoff.next && onOpenSession(handoff.next.target)}>
                    {handoff.next.title}
                  </button>
                </div>
              )
            }
          >
            {canReply && (
              <div className="session-reply" aria-busy={sessionActionPending}>
                <textarea
                  className="run-config-input session-reply-input"
                  rows={2}
                  aria-label={labels.sessionReply}
                  placeholder={labels.replyHint}
                  onKeyDown={event => {
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing &&
                      event.nativeEvent.keyCode !== 229
                    ) {
                      event.preventDefault();
                      if (!event.repeat && !offline && !sessionActionPending && reply.trim()) sendReply();
                    }
                  }}
                  value={reply}
                  disabled={sessionActionPending}
                  onChange={event => setReply(event.target.value)}
                />
                <div className="session-reply-actions">
                  <span title={title}>
                    <TerminalWindow /> {title}
                  </span>
                  <small>{labels.newLine}</small>
                  {canSetPaused && (
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={offline || sessionActionPending}
                      onClick={() => {
                        void performSessionAction(() => onSetPaused(!isPaused));
                      }}
                    >
                      {isPaused ? <Play weight="fill" /> : <Pause weight="fill" />}
                      {isPaused ? labels.resumeSession : labels.pauseSession}
                    </button>
                  )}
                  <button
                    className="primary-button"
                    type="button"
                    disabled={offline || sessionActionPending || !reply.trim()}
                    onClick={sendReply}
                  >
                    {labels.sendReply} <ArrowUp weight="bold" />
                  </button>
                </div>
              </div>
            )}
          </RunLog>
        )}
        <section className="run-overview" hidden={hasGraph && !overview}>
          <header className="run-pane-heading">
            {available ? (
              <div className="handoff-tabs">
                <button type="button" aria-pressed={!handoffOpen} onClick={() => setShowHandoff(false)}>
                  {labels.sessionOverview}
                </button>
                <button type="button" aria-pressed={handoffOpen} onClick={() => setShowHandoff(true)}>
                  {labels.handoff.title}
                </button>
              </div>
            ) : (
              <h2>{isSession ? labels.sessionOverview : labels.overview}</h2>
            )}
            {isSession && !offline && active && (
              <SessionTraceback key={run.id} messages={messages} session={{ id: run.id, onOpen: onOpenSession }} />
            )}
            {hasGraph && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => setOverview(false)}
                aria-label={labels.hideOverview}
              >
                ×
              </button>
            )}
          </header>
          {handoffOpen && (
            <div className="run-overview-content" key="handoff">
              <SessionHandoff
                state={handoff}
                running={run.status === 'running'}
                labels={labels.handoff}
                onOpen={onOpenSession}
                onPlugins={onPlugins}
                document={run.handoffDocument}
                onDocument={onDocument}
              />
            </div>
          )}
          <div className="run-overview-content" hidden={handoffOpen}>
            <dl className="run-overview-stats">
              {!isSession && (
                <div>
                  <dt>{labels.id}</dt>
                  <dd title={run.id}>{run.id}</dd>
                </div>
              )}
              <div>
                <dt>{messages.runtime}</dt>
                <dd>{runtimeLabel}</dd>
              </div>
              {run.model && (
                <div>
                  <dt>{messages.sessionModel}</dt>
                  <dd>{run.model}</dd>
                </div>
              )}
              {run.iteration !== undefined && (
                <div>
                  <dt>{labels.iteration}</dt>
                  <dd>
                    {run.iteration}
                    {run.maxIterations ? ` / ${run.maxIterations}` : ''}
                  </dd>
                </div>
              )}
              {run.memberCount !== undefined && (
                <div>
                  <dt>{labels.members}</dt>
                  <dd>{run.memberCount}</dd>
                </div>
              )}
              {run.runningCount !== undefined && (
                <div>
                  <dt>{labels.running}</dt>
                  <dd>{run.runningCount}</dd>
                </div>
              )}
              {createdAt && !Number.isNaN(createdAt.getTime()) && (
                <div>
                  <dt>{labels.createdAt}</dt>
                  <dd>{createdAt.toLocaleString()}</dd>
                </div>
              )}
              {report?.outcome && (
                <div>
                  <dt>{labels.result}</dt>
                  <dd>{labels.outcome[report.outcome]}</dd>
                </div>
              )}
              {report?.workspaceRoot &&
                (isSession || report.workspaceRoot !== run.workflowVersion?.sourceDirectory) && (
                  <RunOverviewPath label={labels.sourceWorkspace} value={report.workspaceRoot} />
                )}
              {!isSession && <RunVersion version={run.workflowVersion} labels={labels} />}
            </dl>
            {context && (
              <section className="run-context">
                <h3>{labels.context}</h3>
                <div className="run-context-summary">
                  {!!windowSize && <strong className="run-context-percent">{percent(tokens)}</strong>}
                  <p>
                    {tokens.toLocaleString()}
                    {windowSize ? ` / ${windowSize.toLocaleString()}` : ''} tokens
                  </p>
                </div>
                {!!windowSize && (
                  <div className="run-context-bar" aria-hidden="true">
                    {context.segments.length ? (
                      context.segments.map(segment =>
                        segment.count ? (
                          <span
                            key={segment.key}
                            className={'run-context-' + segment.key}
                            style={{ width: `${(segment.count / barTotal) * 100}%` }}
                          />
                        ) : null,
                      )
                    ) : (
                      <span className="run-context-input" style={{ width: `${(tokens / barTotal) * 100}%` }} />
                    )}
                  </div>
                )}
                {context.segments.length > 0 && (
                  <dl className="run-overview-stats run-context-legend">
                    {context.segments.map(
                      segment =>
                        segment.count !== undefined && (
                          <div key={segment.key}>
                            <dt>
                              <i className={'run-context-' + segment.key} aria-hidden="true" />
                              {labels[segment.key]}
                            </dt>
                            <dd>
                              {segment.count.toLocaleString()}
                              {windowSize ? <small>{percent(segment.count)}</small> : null}
                            </dd>
                          </div>
                        ),
                    )}
                    {free !== undefined && (
                      <div>
                        <dt>
                          <i className="run-context-free" aria-hidden="true" />
                          {labels.free}
                        </dt>
                        <dd>
                          {free.toLocaleString()}
                          <small>{percent(free)}</small>
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
              </section>
            )}
            {isSession && traceback && (
              <section className="session-record traceback-origin">
                <h3>{messages.traceback.origin}</h3>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={offline}
                  onClick={() => onOpenSession(traceback.origin)}
                >
                  {traceback.origin}
                </button>
                <span>
                  {messages.traceback.checkpoint} · {traceback.checkpoint}
                </span>
                <span>
                  {messages.traceback.directory} · {traceback.directory}
                </span>
              </section>
            )}
            {available && (
              <button type="button" className="handoff-summary" onClick={() => setShowHandoff(true)}>
                {labels.handoff.title} · {handoff.summary} →
              </button>
            )}
            {isSession && (
              <section className="session-members">
                <h3>{labels.sessionMembers}</h3>
                <div>
                  <RuntimeIcon runtime={sessionRuntime} />
                  {run.model || labels.mainAgent}
                  {run.model && <small>{labels.mainAgent}</small>}
                </div>
              </section>
            )}
            <RunSubagentTopology events={events} labels={labels} showRoot={!isSession} />
            {awaitingEnd && (
              <section className="session-record">
                <h3>{labels.experimentRecord}</h3>
                {messages.evidence.awaitingEnd}
              </section>
            )}
          </div>
        </section>
      </div>
      <dialog
        className="workbench-dialog"
        ref={stopDialog}
        aria-labelledby="stop-run-title"
        aria-describedby="stop-run-message"
      >
        <h2 id="stop-run-title">
          {awaitingEnd
            ? messages.evidence.endSessionTitle
            : isSession
              ? labels.stopSessionTitle
              : labels.stopRunTitle}
        </h2>
        <p id="stop-run-message">
          {awaitingEnd
            ? messages.evidence.endSessionMessage
            : isSession
              ? labels.stopSessionMessage
              : labels.stopRunMessage}
        </p>
        <div className="workbench-dialog-actions">
          <button className="secondary-button" type="button" onClick={() => stopDialog.current?.close()}>
            {messages.cancel}
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={offline || stopDisabled || sessionActionPending}
            onClick={() => {
              stopDialog.current?.close();
              void performSessionAction(onStop);
            }}
          >
            {stopLabel}
          </button>
        </div>
      </dialog>
    </section>
  );
}
