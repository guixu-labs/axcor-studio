import { useId, useRef, type ReactNode, type Ref } from 'react';
import type { SessionModelOption } from '../../shared/executionBackendIpc';
import type {
  GraphRunParams,
  ReviewerThinkingMode,
  Run,
  RuntimeId,
  SessionStartOptions,
} from '../../shared/protocol';
import { RUNTIMES } from '../../shared/protocol';
import type { Messages } from '../i18n';

export interface RunsPanelMessages {
  runs: string;
  reviewRun: string;
  confirmRun: string;
  openGit: string;
  runSource: string;
  runLocation: string;
  currentWorkspace: string;
  chooseProgram: string;
  cancel: string;
  workspace: string;
  noRuns: string;
  runToSeeEvents: string;
  runConfig: string;
  runtime: string;
  runLabel: string;
  runLabelPlaceholder: string;
  runProgramPath: string;
  graphDefault: string;
  graphReviewer: string;
  enabled: string;
  disabled: string;
  graphAdvanced: string;
  cliWrapper: string;
  cpxCapture: string;
  sessionAdvanced: string;
  sessionDefault: string;
  reviewerModelsEmpty: string;
  sessionModelsLoading: string;
  sessionModelsUnavailable: string;
  reviewerThinkingAdaptive: string;
  reviewerThinkingOmitted: string;
  evaluator: string;
  reviewerModel: string;
  reviewerProviderIndex: string;
  reviewerTaskGoal: string;
  reviewerThinking: string;
  reviewerThinkingBudget: string;
  modelPinned: string;
  graphVariables: string;
  addGraphVariable: string;
  paramKeyPlaceholder: string;
  paramValuePlaceholder: string;
  maxParallel: string;
  removeGraphVariable: string;
  agentRuntime: string;
  sessionPrompt: string;
  sessionModel: string;
  sessionSystemPrompt: string;
  sessionMaxIterations: string;
  sessionReviewerEnabled: string;
  prompt: string;
  promptPlaceholder: string;
}

export interface GraphVariableRow {
  key: string;
  value: string;
}

const AGENT_RUNTIME_OPTIONS = [
  { id: 'claude_sdk', label: 'Claude SDK' },
  { id: 'claude_cli', label: 'Claude CLI' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'codex_cli', label: 'Codex CLI' },
];

export function supportsCpx(runtime: string): boolean {
  return ['claude_cli', 'opencode', 'codex_cli'].includes(runtime);
}

interface RunsListProps {
  runs: Run[];
  configuring: boolean;
  openConfig: () => void;
  selectedRunId?: string;
  onSelectRun: (runId: string) => void;
  messages: Pick<RunsPanelMessages, 'runs' | 'runConfig' | 'noRuns' | 'runToSeeEvents'>;
}

interface RunConfigurationProps {
  workspacePath: string;
  isolationWarning?: string;
  isolationRef?: Ref<HTMLInputElement>;
  openChanges: () => void;
  replaySource?: string;
  children?: ReactNode;
  onRun: (showReview?: () => void) => void;
  runDisabled?: boolean;
  evidenceConfig?: {
    enabled: boolean;
    setEnabled: (value: boolean) => void;
    pending: boolean;
    labels: Messages['evidence'];
  };
  runtime: RuntimeId;
  onRuntimeChange: (runtime: RuntimeId) => void;
  runLabel: string;
  onRunLabelChange: (value: string) => void;
  runProgramPath: string;
  defaultProgramPath: string;
  onRunProgramPathChange: (value: string) => void;
  graphVariables: GraphVariableRow[];
  onGraphVariablesChange: (rows: GraphVariableRow[]) => void;
  graphOptions: GraphRunParams;
  onGraphOptionsChange: (options: GraphRunParams) => void;
  maxParallel: string;
  onMaxParallelChange: (value: string) => void;
  runPrompt: string;
  onRunPromptChange: (value: string) => void;
  sessionPrompt: string;
  onSessionPromptChange: (value: string) => void;
  sessionRuntime: string;
  onSessionRuntimeChange: (value: string) => void;
  sessionModel: string;
  sessionModels: SessionModelOption[];
  sessionModelPlaceholder: string;
  onSessionModelChange: (value: string) => void;
  sessionSystemPrompt: string;
  onSessionSystemPromptChange: (value: string) => void;
  sessionMaxIterations: string;
  onSessionMaxIterationsChange: (value: string) => void;
  sessionReviewerEnabled: boolean;
  onSessionReviewerEnabledChange: (value: boolean) => void;
  sessionOptions: SessionStartOptions;
  onSessionOptionsChange: (options: SessionStartOptions) => void;
  reviewerModels: SessionModelOption[] | 'loading' | 'unavailable';
  reviewerModel?: SessionModelOption;
  reviewerThinkingMode?: ReviewerThinkingMode;
  messages: RunsPanelMessages;
}

export function RunsList({
  configuring,
  openConfig,
  runs,
  selectedRunId,
  onSelectRun,
  messages,
}: RunsListProps): JSX.Element {
  return (
    <div className="runs-panel">
      <div className="run-list" role="listbox" aria-label={messages.runs}>
        {runs.length ? (
          runs.map(run => (
            <button
              className={'run-entry' + (run.id === selectedRunId ? ' active' : '')}
              role="option"
              aria-selected={run.id === selectedRunId}
              key={run.id}
              type="button"
              onClick={() => onSelectRun(run.id)}
            >
              <i className={'run-dot ' + run.status} aria-hidden="true" />
              <span className="run-entry-title">{run.workflowId}</span>
              <small>{new Date(run.createdAt).toLocaleTimeString()}</small>
            </button>
          ))
        ) : (
          <div className="run-list-empty">
            <strong>{messages.noRuns}</strong>
            <p>{messages.runToSeeEvents}</p>
          </div>
        )}
      </div>
      <button className="run-config-toggle" type="button" aria-expanded={configuring} onClick={openConfig}>
        {messages.runConfig}
      </button>
    </div>
  );
}

export function RunConfiguration({
  workspacePath,
  isolationWarning,
  isolationRef,
  openChanges,
  replaySource,
  children,
  onRun,
  runDisabled,
  evidenceConfig,
  runtime,
  onRuntimeChange,
  runLabel,
  onRunLabelChange,
  runProgramPath,
  defaultProgramPath,
  onRunProgramPathChange,
  graphVariables,
  onGraphVariablesChange,
  graphOptions,
  onGraphOptionsChange,
  maxParallel,
  onMaxParallelChange,
  runPrompt,
  onRunPromptChange,
  sessionPrompt,
  onSessionPromptChange,
  sessionRuntime,
  onSessionRuntimeChange,
  sessionModel,
  sessionModels,
  sessionModelPlaceholder,
  onSessionModelChange,
  sessionSystemPrompt,
  onSessionSystemPromptChange,
  sessionMaxIterations,
  onSessionMaxIterationsChange,
  sessionReviewerEnabled,
  onSessionReviewerEnabledChange,
  sessionOptions,
  onSessionOptionsChange,
  reviewerModels,
  reviewerModel,
  reviewerThinkingMode,
  messages,
}: RunConfigurationProps): JSX.Element {
  const isolationHelpDialog = useRef<HTMLDialogElement>(null);
  const isolationHelpId = useId();
  const thinkingModes = reviewerModel?.thinkingModes ?? [];
  const thinkingLabels: Record<ReviewerThinkingMode, string> = {
    disabled: messages.disabled,
    enabled: messages.enabled,
    adaptive: messages.reviewerThinkingAdaptive,
    omitted: messages.reviewerThinkingOmitted,
  };
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const disabled = runDisabled || (runtime === 'session' && !sessionModel);
  const review = () => {
    if (!disabled) onRun(() => confirmDialog.current?.showModal());
  };
  const graph = runtime === 'workflow';
  const programPath = runProgramPath.trim() || defaultProgramPath;
  const agent = AGENT_RUNTIME_OPTIONS.find(item => item.id === sessionRuntime)?.label ?? sessionRuntime;
  const target = graph ? programPath.split(/[\\/]/).pop() || messages.chooseProgram : agent;
  const fullPath =
    !workspacePath || !programPath || /^(?:[a-z]:)?[\\/]/i.test(programPath)
      ? programPath
      : workspacePath.replace(/[\\/]$/, '') + '/' + programPath;
  const detail = graph ? fullPath : sessionModel || sessionModelPlaceholder;

  return (
    <section
      className="run-setup"
      role="tabpanel"
      aria-label={messages.runConfig}
      onKeyDown={event => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!event.repeat && !confirmDialog.current?.open && !isolationHelpDialog.current?.open) review();
      }}
    >
      <div className="run-setup-scroll">
        <div className="run-setup-inner">
          <h2>{messages.runConfig}</h2>
          {children}
          <div className="run-config">
            <label className="run-config-field">
              <span className="run-config-title">{messages.runtime}</span>
              <select
                className="run-config-select"
                autoFocus
                value={runtime}
                aria-label={messages.runtime}
                onChange={event => onRuntimeChange(event.target.value as RuntimeId)}
              >
                {RUNTIMES.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {runtime === 'workflow' && (
              <>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.runProgramPath}</span>
                  <input
                    className="run-config-input"
                    type="text"
                    value={runProgramPath}
                    placeholder={defaultProgramPath}
                    aria-label={messages.runProgramPath}
                    onChange={event => onRunProgramPathChange(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Tab' && !event.shiftKey && !event.currentTarget.value && defaultProgramPath)
                        onRunProgramPathChange(defaultProgramPath);
                    }}
                  />
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.runLabel}</span>
                  <input
                    className="run-config-input"
                    type="text"
                    value={runLabel}
                    placeholder={messages.runLabelPlaceholder}
                    aria-label={messages.runLabel}
                    onChange={event => onRunLabelChange(event.target.value)}
                  />
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.maxParallel}</span>
                  <input
                    className="run-config-input"
                    type="number"
                    min={1}
                    value={maxParallel}
                    aria-label={messages.maxParallel}
                    onChange={event => onMaxParallelChange(event.target.value)}
                  />
                </label>
                <div className="run-config-field">
                  <div className="run-params-heading">
                    <span className="run-config-title">{messages.graphVariables}</span>
                    <button
                      className="icon-button run-param-add"
                      type="button"
                      aria-label={messages.addGraphVariable}
                      title={messages.addGraphVariable}
                      onClick={() => onGraphVariablesChange([...graphVariables, { key: '', value: '' }])}
                    >
                      +
                    </button>
                  </div>
                  {graphVariables.map((row, index) => (
                    <div className="run-param-row" key={index}>
                      <input
                        className="run-config-input"
                        type="text"
                        value={row.key}
                        placeholder={messages.paramKeyPlaceholder}
                        aria-label={messages.paramKeyPlaceholder}
                        onChange={event =>
                          onGraphVariablesChange(
                            graphVariables.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, key: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <input
                        className="run-config-input"
                        type="text"
                        value={row.value}
                        placeholder={messages.paramValuePlaceholder}
                        aria-label={messages.paramValuePlaceholder}
                        onChange={event =>
                          onGraphVariablesChange(
                            graphVariables.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, value: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <button
                        className="run-param-remove"
                        type="button"
                        aria-label={messages.removeGraphVariable}
                        onClick={() =>
                          onGraphVariablesChange(graphVariables.filter((_item, itemIndex) => itemIndex !== index))
                        }
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.prompt}</span>
                  <textarea
                    className="run-config-input run-config-textarea"
                    rows={3}
                    value={runPrompt}
                    placeholder={messages.promptPlaceholder}
                    aria-label={messages.prompt}
                    onChange={event => onRunPromptChange(event.target.value)}
                  />
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.agentRuntime}</span>
                  <select
                    className="run-config-select"
                    aria-label={messages.agentRuntime}
                    value={graphOptions.runtime ?? ''}
                    onChange={event =>
                      onGraphOptionsChange({ ...graphOptions, runtime: event.target.value || undefined })
                    }
                  >
                    <option value="">{messages.graphDefault}</option>
                    {AGENT_RUNTIME_OPTIONS.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                {graphOptions.runtime && (
                  <label className="run-config-field">
                    <span className="run-config-title">{messages.sessionModel}</span>
                    <select
                      className="run-config-select"
                      aria-label={messages.sessionModel}
                      value={sessionModel}
                      onChange={event => onSessionModelChange(event.target.value)}
                    >
                      <option value="">{messages.graphDefault}</option>
                      {sessionModels.map(option => (
                        <option key={option.model} value={option.model}>
                          {option.model}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="run-config-field">
                  <span className="run-config-title">{messages.sessionSystemPrompt}</span>
                  <textarea
                    className="run-config-input run-config-textarea"
                    rows={3}
                    value={graphOptions.system_prompt ?? ''}
                    onChange={event =>
                      onGraphOptionsChange({ ...graphOptions, system_prompt: event.target.value || undefined })
                    }
                  />
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.sessionMaxIterations}</span>
                  <input
                    className="run-config-input"
                    type="number"
                    min={1}
                    value={graphOptions.max_iterations ?? ''}
                    onChange={event =>
                      onGraphOptionsChange({
                        ...graphOptions,
                        max_iterations: event.target.valueAsNumber || undefined,
                      })
                    }
                  />
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.graphReviewer}</span>
                  <select
                    className="run-config-select"
                    aria-label={messages.graphReviewer}
                    value={graphOptions.reviewer_enabled === undefined ? '' : String(graphOptions.reviewer_enabled)}
                    onChange={event => {
                      const value = event.target.value;
                      onGraphOptionsChange({
                        ...graphOptions,
                        reviewer_enabled: value === '' ? undefined : value === 'true',
                      });
                    }}
                  >
                    <option value="">{messages.graphDefault}</option>
                    <option value="true">{messages.enabled}</option>
                    <option value="false">{messages.disabled}</option>
                  </select>
                </label>
                <details>
                  <summary className="run-config-title">{messages.graphAdvanced}</summary>
                  <div className="run-advanced-fields">
                    {(
                      [
                        ['cli_wrapper', messages.cliWrapper],
                        ['evaluator', messages.evaluator],
                        ['reviewer_model', messages.reviewerModel],
                        ['reviewer_task_goal', messages.reviewerTaskGoal],
                      ] as const
                    ).map(([key, label]) => (
                      <label className="run-config-field" key={key}>
                        <span className="run-config-title">{label}</span>
                        <input
                          className="run-config-input"
                          type="text"
                          value={graphOptions[key] ?? ''}
                          onChange={event =>
                            onGraphOptionsChange({ ...graphOptions, [key]: event.target.value || undefined })
                          }
                        />
                      </label>
                    ))}
                    {(
                      [
                        ['reviewer_provider_index', messages.reviewerProviderIndex],
                        ['reviewer_thinking_budget_tokens', messages.reviewerThinkingBudget],
                      ] as const
                    ).map(([key, label]) => (
                      <label className="run-config-field" key={key}>
                        <span className="run-config-title">{label}</span>
                        <input
                          className="run-config-input"
                          type="number"
                          min={0}
                          value={graphOptions[key] ?? ''}
                          onChange={event => {
                            const value = event.target.valueAsNumber;
                            onGraphOptionsChange({ ...graphOptions, [key]: Number.isNaN(value) ? undefined : value });
                          }}
                        />
                      </label>
                    ))}
                    {(
                      [
                        ['reviewer_thinking_enabled', messages.reviewerThinking],
                        ['model_pinned', messages.modelPinned],
                      ] as const
                    ).map(([key, label]) => (
                      <label className="run-config-field" key={key}>
                        <span className="run-config-title">{label}</span>
                        <select
                          className="run-config-select"
                          aria-label={label}
                          value={String(graphOptions[key] ?? '')}
                          onChange={event => {
                            const value = event.target.value;
                            onGraphOptionsChange({
                              ...graphOptions,
                              [key]: value === '' ? undefined : value === 'true',
                            });
                          }}
                        >
                          <option value="">{messages.graphDefault}</option>
                          <option value="true">{messages.enabled}</option>
                          <option value="false">{messages.disabled}</option>
                        </select>
                      </label>
                    ))}
                  </div>
                </details>
              </>
            )}
            {runtime === 'session' && (
              <>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.sessionPrompt}</span>
                  <textarea
                    className="run-config-input run-config-textarea"
                    rows={4}
                    value={sessionPrompt}
                    aria-label={messages.sessionPrompt}
                    onChange={event => onSessionPromptChange(event.target.value)}
                  />
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.agentRuntime}</span>
                  <select
                    className="run-config-select"
                    value={sessionRuntime}
                    aria-label={messages.agentRuntime}
                    onChange={event => onSessionRuntimeChange(event.target.value)}
                  >
                    {AGENT_RUNTIME_OPTIONS.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="run-config-field">
                  <span className="run-config-title">{messages.sessionModel}</span>
                  <select
                    className="run-config-select"
                    value={sessionModel}
                    aria-label={messages.sessionModel}
                    disabled={!sessionModels.length}
                    onChange={event => onSessionModelChange(event.target.value)}
                  >
                    <option value="" disabled hidden={sessionModels.length > 0}>
                      {sessionModelPlaceholder}
                    </option>
                    {sessionModels.map(option => (
                      <option key={option.model} value={option.model}>
                        {option.model}
                      </option>
                    ))}
                  </select>
                </label>
                {supportsCpx(sessionRuntime) && (
                  <label className="run-config-field">
                    <span className="run-config-title">{messages.cpxCapture}</span>
                    <select
                      className="run-config-select"
                      aria-label={messages.cpxCapture}
                      value={sessionOptions.cli_wrapper ?? 'default'}
                      onChange={event => {
                        const value = event.target.value;
                        onSessionOptionsChange({
                          ...sessionOptions,
                          cli_wrapper: value === 'default' ? undefined : value === 'cpx' ? 'cpx' : '',
                        });
                      }}
                    >
                      <option value="default">{messages.sessionDefault}</option>
                      <option value="cpx">{messages.enabled}</option>
                      <option value="">{messages.disabled}</option>
                    </select>
                  </label>
                )}
                <details>
                  <summary className="run-config-title">{messages.sessionAdvanced}</summary>
                  <div className="run-advanced-fields">
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.sessionSystemPrompt}</span>
                      <textarea
                        className="run-config-input run-config-textarea"
                        rows={3}
                        value={sessionSystemPrompt}
                        aria-label={messages.sessionSystemPrompt}
                        onChange={event => onSessionSystemPromptChange(event.target.value)}
                      />
                    </label>
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.sessionMaxIterations}</span>
                      <input
                        className="run-config-input"
                        type="number"
                        min={1}
                        value={sessionMaxIterations}
                        aria-label={messages.sessionMaxIterations}
                        onChange={event => onSessionMaxIterationsChange(event.target.value)}
                      />
                    </label>
                    <label className="run-config-field run-config-check">
                      <input
                        type="checkbox"
                        checked={sessionReviewerEnabled}
                        aria-label={messages.sessionReviewerEnabled}
                        onChange={event => onSessionReviewerEnabledChange(event.target.checked)}
                      />
                      <span className="run-config-title">{messages.sessionReviewerEnabled}</span>
                    </label>
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.reviewerModel}</span>
                      <select
                        className="run-config-select"
                        aria-label={messages.reviewerModel}
                        disabled={!sessionReviewerEnabled || !Array.isArray(reviewerModels) || !reviewerModels.length}
                        value={reviewerModel?.providerIndex ?? ''}
                        onChange={event =>
                          onSessionOptionsChange({
                            ...sessionOptions,
                            reviewer_provider_index: event.target.value ? Number(event.target.value) : undefined,
                            reviewer_thinking_mode: undefined,
                          })
                        }
                      >
                        <option value="">
                          {reviewerModels === 'loading'
                            ? messages.sessionModelsLoading
                            : reviewerModels === 'unavailable'
                              ? messages.sessionModelsUnavailable
                              : reviewerModels.length
                                ? messages.sessionDefault
                                : messages.reviewerModelsEmpty}
                        </option>
                        {Array.isArray(reviewerModels) &&
                          reviewerModels.map(option => (
                            <option key={option.providerIndex} value={option.providerIndex}>
                              {option.model}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.reviewerThinking}</span>
                      <select
                        className="run-config-select"
                        aria-label={messages.reviewerThinking}
                        disabled={!sessionReviewerEnabled || !thinkingModes.length}
                        value={reviewerThinkingMode ?? ''}
                        onChange={event =>
                          onSessionOptionsChange({
                            ...sessionOptions,
                            reviewer_thinking_mode: thinkingModes.find(mode => mode === event.target.value),
                          })
                        }
                      >
                        <option value="">{messages.sessionDefault}</option>
                        {thinkingModes.map(mode => (
                          <option key={mode} value={mode}>
                            {thinkingLabels[mode]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.reviewerThinkingBudget}</span>
                      <input
                        className="run-config-input"
                        type="number"
                        min={1024}
                        placeholder={messages.sessionDefault}
                        disabled={!sessionReviewerEnabled || reviewerThinkingMode !== 'enabled'}
                        value={sessionOptions.reviewer_thinking_budget_tokens ?? ''}
                        onChange={event =>
                          onSessionOptionsChange({
                            ...sessionOptions,
                            reviewer_thinking_budget_tokens:
                              event.target.value === '' ? undefined : event.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.evaluator}</span>
                      <select
                        className="run-config-select"
                        aria-label={messages.evaluator}
                        value={sessionOptions.evaluator ?? ''}
                        onChange={event =>
                          onSessionOptionsChange({ ...sessionOptions, evaluator: event.target.value || undefined })
                        }
                      >
                        <option value="">{messages.sessionDefault}</option>
                        {['passthrough', 'always_complete', 'feedback', 'max_iteration'].map(evaluator => (
                          <option key={evaluator} value={evaluator}>
                            {evaluator}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="run-config-field">
                      <span className="run-config-title">{messages.reviewerTaskGoal}</span>
                      <textarea
                        className="run-config-input run-config-textarea"
                        rows={3}
                        disabled={!sessionReviewerEnabled}
                        value={sessionOptions.reviewer_task_goal ?? ''}
                        onChange={event =>
                          onSessionOptionsChange({ ...sessionOptions, reviewer_task_goal: event.target.value })
                        }
                      />
                    </label>
                  </div>
                </details>
              </>
            )}
          </div>
        </div>
      </div>
      {isolationWarning && (
        <div className="run-isolation-warning" role="status">
          <span>{isolationWarning}</span>
          {isolationWarning !== evidenceConfig?.labels.unsaved && (
            <button className="secondary-button" type="button" onClick={openChanges}>
              {messages.openGit}
            </button>
          )}
        </div>
      )}
      <div className="run-dock">
        <div className="run-target" title={detail}>
          <strong>{target}</strong>
          <span>{detail}</span>
        </div>
        {evidenceConfig && (
          <div className="run-config run-evidence-config">
            <div className="run-evidence-option">
              <label className="run-config-field run-config-check">
                <input
                  type="checkbox"
                  ref={isolationRef}
                  checked={evidenceConfig.enabled}
                  disabled={evidenceConfig.pending}
                  onChange={event => evidenceConfig.setEnabled(event.target.checked)}
                />
                <span className="run-config-title">{evidenceConfig.labels.isolatedRun}</span>
              </label>
              <button
                className="secondary-button run-evidence-help-button"
                type="button"
                aria-label={evidenceConfig.labels.isolationHelp}
                aria-haspopup="dialog"
                onClick={() => isolationHelpDialog.current?.showModal()}
              >
                ?
              </button>
            </div>
            <dialog className="workbench-dialog" ref={isolationHelpDialog} aria-labelledby={isolationHelpId}>
              <h2 id={isolationHelpId}>{evidenceConfig.labels.isolationHelp}</h2>
              <ul className="run-evidence-help">
                <li>{evidenceConfig.labels.isolationDirectory}</li>
                <li>{evidenceConfig.labels.isolationPaths}</li>
                <li>{evidenceConfig.labels.isolationSource}</li>
                <li>{evidenceConfig.labels.isolationLimit}</li>
                {runtime === 'workflow' && <li>{evidenceConfig.labels.isolationGraph}</li>}
                <li>{evidenceConfig.labels.isolationOutput}</li>
              </ul>
              <form className="workbench-dialog-actions" method="dialog">
                <button className="secondary-button" type="submit">
                  {evidenceConfig.labels.isolationHelpClose}
                </button>
              </form>
            </dialog>
          </div>
        )}
        <button
          className="run-action"
          type="button"
          disabled={disabled}
          aria-label={messages.reviewRun}
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          onClick={review}
        >
          <span>{messages.reviewRun}</span>
          <b aria-hidden="true">{navigator.platform.startsWith('Mac') ? '⌘ ↵' : 'Ctrl ↵'}</b>
        </button>
      </div>
      <dialog className="workbench-dialog run-confirm" ref={confirmDialog} aria-label={messages.confirmRun}>
        <h2>{messages.confirmRun}</h2>
        <dl>
          <dt>{messages.runtime}</dt>
          <dd>{RUNTIMES.find(item => item.id === runtime)?.label}</dd>
          <dt>{graph ? messages.runProgramPath : messages.agentRuntime}</dt>
          <dd>{graph ? fullPath : agent + ' · ' + sessionModel}</dd>
          <dt>{messages.workspace}</dt>
          <dd>{workspacePath}</dd>
          <dt>{messages.runLocation}</dt>
          <dd>{evidenceConfig?.enabled ? evidenceConfig.labels.isolatedRun : messages.currentWorkspace}</dd>
          {replaySource && (
            <>
              <dt>{messages.runSource}</dt>
              <dd>{replaySource}</dd>
            </>
          )}
        </dl>
        <div className="workbench-dialog-actions">
          <button className="secondary-button" type="button" onClick={() => confirmDialog.current?.close()}>
            {messages.cancel}
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={disabled}
            onClick={() => {
              confirmDialog.current?.close();
              onRun();
            }}
          >
            {messages.confirmRun}
          </button>
        </div>
      </dialog>
    </section>
  );
}
