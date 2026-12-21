import { useId, useRef, type ReactNode, type Ref } from 'react';
import type { SessionModelOption } from '../../shared/executionBackendIpc';
import type {
  GraphRunParams,
  InputSnapshot,
  ReviewerThinkingMode,
  RuntimeId,
  SessionStartOptions,
} from '../../shared/protocol';
import { RUNTIMES } from '../../shared/protocol';
import type { Messages } from '../i18n';

import {
  ArrowLeft,
  ArrowUpRight,
  BracketsCurly,
  CaretDown,
  CaretRight,
  Checks,
  FolderOpen,
  GitBranch,
  Info,
  PencilSimple,
  Play,
  Plus,
  SlidersHorizontal,
  TerminalWindow,
  Trash,
  TreeStructure,
  X,
  type Icon,
} from '@phosphor-icons/react';
import './run-configuration.css';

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

interface RunConfigurationProps {
  workspacePath: string;
  inputSnapshot?: InputSnapshot;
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
  messages: Messages;
  onProviders?: () => void;
  onBack?: () => void;
  onOpenFile?: (path: string) => void;
  workflowFiles?: string[];
  english?: boolean;
}

function Group({
  icon: Mark,
  title,
  hint,
  children,
}: {
  icon: Icon;
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <details
      onToggle={event => {
        const el = event.currentTarget;
        if (el.open && el.matches(':focus-within')) el.scrollIntoView({ block: 'nearest' });
      }}
    >
      <summary>
        <CaretRight className="angle" />
        <Mark />
        <span>{title}</span>
        <small title={hint}>{hint}</small>
      </summary>
      <div className="cfg-grid">{children}</div>
    </details>
  );
}

export function RunConfiguration({
  workspacePath,
  onProviders,
  onBack,
  onOpenFile,
  workflowFiles = [],
  english = false,
  inputSnapshot,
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
  const modeName = useId();
  const debugLabel = english ? 'Debug in current workspace' : '当前工作区调试';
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

  const target = graph ? programPath.split(/[\\/]/).pop() || messages.chooseProgram : 'Controller Session';
  const fullPath =
    !workspacePath || !programPath || /^(?:[a-z]:)?[\\/]/i.test(programPath)
      ? programPath
      : workspacePath.replace(/[\\/]$/, '') + '/' + programPath;
  const detail = graph ? fullPath : sessionModel || sessionModelPlaceholder;

  const pathField = useRef<HTMLInputElement>(null);
  const filesId = useId();
  const modeId = useId();
  const hintId = useId();
  const project = workspacePath.split(/[\\/]/).filter(Boolean).at(-1) || messages.workspace;
  const inherited = graph ? messages.graphDefault : messages.sessionDefault;
  const agentRuntime = graph ? graphOptions.runtime : sessionRuntime;
  const agent = AGENT_RUNTIME_OPTIONS.find(item => item.id === agentRuntime)?.label ?? agentRuntime ?? inherited;
  const variableCount = graphVariables.filter(row => row.key.trim()).length;
  const variableSummary = variableCount
    ? variableCount + (english ? ' variables' : ' 个变量')
    : english
      ? 'No variables'
      : '未添加变量';
  const parallelSummary = maxParallel
    ? messages.maxParallel + ' ' + maxParallel
    : english
      ? 'Default parallelism'
      : '默认并行数';
  const reviewer = graph ? graphOptions.reviewer_enabled : sessionReviewerEnabled;
  const reviewerHint =
    reviewer === undefined
      ? inherited
      : reviewer
        ? (graph ? graphOptions.reviewer_model : reviewerModel?.model) || messages.enabled
        : messages.disabled;
  const iterations = graph ? graphOptions.max_iterations : sessionMaxIterations;
  const evaluator = graph ? graphOptions.evaluator : sessionOptions.evaluator;
  const wrapper = graph ? graphOptions.cli_wrapper : sessionOptions.cli_wrapper;
  const setGraph = (values: GraphRunParams) => onGraphOptionsChange({ ...graphOptions, ...values });
  const graphText = (label: string, key: 'reviewer_model' | 'reviewer_task_goal' | 'evaluator' | 'cli_wrapper') => (
    <label>
      {label}
      <input
        value={graphOptions[key] ?? ''}
        placeholder={inherited}
        onChange={event => setGraph({ [key]: event.target.value || undefined })}
      />
    </label>
  );
  const graphToggle = (label: string, key: 'reviewer_enabled' | 'reviewer_thinking_enabled' | 'model_pinned') => (
    <label>
      {label}
      <select
        aria-label={label}
        value={String(graphOptions[key] ?? '')}
        onChange={event => setGraph({ [key]: event.target.value ? event.target.value === 'true' : undefined })}
      >
        <option value="">{inherited}</option>
        <option value="true">{messages.enabled}</option>
        <option value="false">{messages.disabled}</option>
      </select>
    </label>
  );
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
      <div className="cfg-scroll" key={runtime}>
        <div className="cfg-inner">
          <div className="cfg-header">
            <h2>{messages.runConfig}</h2>
            {onBack && (
              <button type="button" onClick={onBack}>
                <ArrowLeft />
                {english ? 'Back' : '返回'}
              </button>
            )}
          </div>
          {children}
          <div className="cfg-modes" role="tablist" aria-label={messages.runtime}>
            {RUNTIMES.map(({ id, label }) => (
              <button
                type="button"
                key={id}
                role="tab"
                aria-selected={runtime === id}
                tabIndex={runtime === id ? 0 : -1}
                aria-controls={modeId}
                id={modeId + id}
                onClick={() => onRuntimeChange(id)}
                onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  const first = event.key === 'Home' || (event.key !== 'End' && !graph);
                  const next = first ? 'workflow' : 'session';
                  onRuntimeChange(next);
                  requestAnimationFrame(() => document.getElementById(modeId + next)?.focus());
                }}
              >
                {id === 'workflow' ? <TreeStructure /> : <TerminalWindow />}
                {label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={modeId} aria-labelledby={modeId + runtime}>
            {graph ? (
              <>
                <div className="cfg-grid">
                  <label>
                    {english ? 'Workflow file' : '工作流文件'}
                    <div className="cfg-filename">
                      <input
                        ref={pathField}
                        type="text"
                        list={filesId}
                        value={runProgramPath}
                        placeholder={defaultProgramPath}
                        title={fullPath}
                        aria-label={messages.runProgramPath}
                        onChange={event => onRunProgramPathChange(event.target.value)}
                        onKeyDown={event => {
                          if (
                            event.key === 'Tab' &&
                            !event.shiftKey &&
                            !event.currentTarget.value &&
                            defaultProgramPath
                          )
                            onRunProgramPathChange(defaultProgramPath);
                        }}
                      />
                      <span aria-hidden="true">
                        {programPath ? target : english ? 'Select YAML file' : '选择 YAML 文件'}
                      </span>
                      {!!workflowFiles.length && <CaretDown aria-hidden="true" />}
                      <datalist id={filesId}>
                        {workflowFiles.map(path => (
                          <option key={path} value={path} />
                        ))}
                      </datalist>
                    </div>
                  </label>
                  <label>
                    {messages.runLabel}
                    <input
                      value={runLabel}
                      placeholder={programPath ? target : messages.runLabelPlaceholder}
                      onChange={event => onRunLabelChange(event.target.value)}
                    />
                  </label>
                </div>
                <div className="cfg-path">
                  <button
                    type="button"
                    title={fullPath}
                    onClick={() => {
                      pathField.current?.focus();
                      pathField.current?.select();
                    }}
                  >
                    <span>{fullPath || (english ? 'Enter a path' : '输入工作流路径')}</span>
                    <PencilSimple />
                  </button>
                  {onOpenFile && (
                    <button type="button" disabled={!programPath} onClick={() => onOpenFile(programPath)}>
                      {english ? 'Open file' : '打开文件'}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p>
                {english
                  ? 'Start a standalone session with a workspace provider.'
                  : '启动独立会话，使用当前工作区的 Controller 模型供应商。'}
              </p>
            )}
            <div className="cfg-grid">
              <label>
                {messages.agentRuntime}
                <select
                  value={agentRuntime ?? ''}
                  aria-label={messages.agentRuntime}
                  onChange={event =>
                    graph
                      ? setGraph({ runtime: event.target.value || undefined })
                      : onSessionRuntimeChange(event.target.value)
                  }
                >
                  {graph && <option value="">{inherited}</option>}
                  {AGENT_RUNTIME_OPTIONS.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <div className="cfg-model">
                  <label htmlFor={modeId + 'model'}>{messages.sessionModel}</label>
                  {onProviders && (
                    <button type="button" onClick={onProviders}>
                      {english ? 'Providers' : '模型供应商'}
                      <ArrowUpRight />
                    </button>
                  )}
                </div>
                <select
                  id={modeId + 'model'}
                  value={sessionModel}
                  disabled={!agentRuntime || (!graph && !sessionModels.length)}
                  onChange={event => onSessionModelChange(event.target.value)}
                >
                  <option value="" disabled={!graph} hidden={!graph && !!sessionModels.length}>
                    {graph ? inherited : sessionModelPlaceholder}
                  </option>
                  {sessionModels.map(option => (
                    <option key={option.model} value={option.model}>
                      {option.model}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="cfg-grid cfg-prompts">
              <label>
                {graph ? (english ? 'Prompt (optional)' : '提示词（可选）') : messages.sessionPrompt}
                <textarea
                  aria-label={graph ? messages.prompt : messages.sessionPrompt}
                  placeholder={
                    graph
                      ? english
                        ? 'Extra instructions…'
                        : '补充本次运行要求…'
                      : english
                        ? 'Describe your task'
                        : '描述本次会话的任务'
                  }
                  value={graph ? runPrompt : sessionPrompt}
                  onChange={event =>
                    graph ? onRunPromptChange(event.target.value) : onSessionPromptChange(event.target.value)
                  }
                />
              </label>
              <label>
                {messages.sessionSystemPrompt}
                <textarea
                  value={graph ? (graphOptions.system_prompt ?? '') : sessionSystemPrompt}
                  placeholder={inherited}
                  onChange={event =>
                    graph
                      ? setGraph({ system_prompt: event.target.value || undefined })
                      : onSessionSystemPromptChange(event.target.value)
                  }
                />
              </label>
            </div>
            <div className="cfg-groups">
              {graph && (
                <Group
                  title={english ? 'Workflow parameters' : '工作流参数'}
                  icon={BracketsCurly}
                  hint={variableSummary + ' · ' + parallelSummary}
                >
                  {graphVariables.map((row, index) => (
                    <div className="run-param-row" key={index}>
                      {(['key', 'value'] as const).map(field => (
                        <label key={field}>
                          {field === 'key' ? (english ? 'Variable' : '变量名') : english ? 'Value' : '变量值'}
                          <input
                            value={row[field]}
                            placeholder={
                              field === 'key' ? messages.paramKeyPlaceholder : messages.paramValuePlaceholder
                            }
                            onChange={event =>
                              onGraphVariablesChange(
                                graphVariables.map((item, i) =>
                                  i === index ? { ...item, [field]: event.target.value } : item,
                                ),
                              )
                            }
                          />
                        </label>
                      ))}
                      <button
                        type="button"
                        aria-label={messages.removeGraphVariable}
                        onClick={() => onGraphVariablesChange(graphVariables.filter((_, i) => i !== index))}
                      >
                        <Trash />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => onGraphVariablesChange([...graphVariables, { key: '', value: '' }])}
                  >
                    <Plus />
                    {messages.addGraphVariable}
                  </button>
                  <label>
                    {messages.maxParallel}
                    <input
                      type="number"
                      min="1"
                      value={maxParallel}
                      placeholder={inherited}
                      onChange={event => onMaxParallelChange(event.target.value)}
                    />
                  </label>
                </Group>
              )}
              <Group title="Reviewer" icon={Checks} hint={reviewerHint}>
                {graph ? (
                  <>
                    {graphToggle(messages.graphReviewer, 'reviewer_enabled')}
                    {graphText(messages.reviewerModel, 'reviewer_model')}
                    {graphText(messages.reviewerTaskGoal, 'reviewer_task_goal')}
                    {graphToggle(messages.reviewerThinking, 'reviewer_thinking_enabled')}
                    {(
                      [
                        ['reviewer_provider_index', messages.reviewerProviderIndex],
                        ['reviewer_thinking_budget_tokens', messages.reviewerThinkingBudget],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key}>
                        {label}
                        <input
                          type="number"
                          min={0}
                          placeholder={inherited}
                          value={graphOptions[key] ?? ''}
                          onChange={event =>
                            setGraph({ [key]: event.target.value === '' ? undefined : event.target.valueAsNumber })
                          }
                        />
                      </label>
                    ))}
                  </>
                ) : (
                  <>
                    <label className="cfg-check">
                      <input
                        type="checkbox"
                        checked={sessionReviewerEnabled}
                        aria-label={messages.sessionReviewerEnabled}
                        onChange={event => onSessionReviewerEnabledChange(event.target.checked)}
                      />
                      <span>{messages.sessionReviewerEnabled}</span>
                    </label>
                    <label>
                      <span>{messages.reviewerModel}</span>
                      <select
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
                    <label>
                      <span>{messages.reviewerThinking}</span>
                      <select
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
                    <label>
                      <span>{messages.reviewerThinkingBudget}</span>
                      <input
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
                    <label>
                      <span>{messages.reviewerTaskGoal}</span>
                      <textarea
                        rows={3}
                        disabled={!sessionReviewerEnabled}
                        value={sessionOptions.reviewer_task_goal ?? ''}
                        onChange={event =>
                          onSessionOptionsChange({ ...sessionOptions, reviewer_task_goal: event.target.value })
                        }
                      />
                    </label>
                  </>
                )}
              </Group>
              <Group
                title={english ? 'Execution strategy' : '执行策略'}
                icon={SlidersHorizontal}
                hint={
                  [
                    evaluator,
                    iterations && messages.sessionMaxIterations + ' ' + iterations,
                    graph && graphOptions.model_pinned !== undefined && messages.modelPinned,
                  ]
                    .filter(Boolean)
                    .join(' · ') || inherited
                }
              >
                {graph ? (
                  graphText(messages.evaluator, 'evaluator')
                ) : (
                  <label>
                    <span>{messages.evaluator}</span>
                    <select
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
                )}
                <label>
                  {messages.sessionMaxIterations}
                  <input
                    type="number"
                    min={1}
                    placeholder={inherited}
                    value={iterations ?? ''}
                    onChange={event =>
                      graph
                        ? setGraph({ max_iterations: event.target.valueAsNumber || undefined })
                        : onSessionMaxIterationsChange(event.target.value)
                    }
                  />
                </label>
                {graph && graphToggle(messages.modelPinned, 'model_pinned')}
              </Group>
              {(graph || supportsCpx(sessionRuntime)) && (
                <Group
                  title={english ? 'Advanced' : '高级选项'}
                  icon={TerminalWindow}
                  hint={
                    (graph ? messages.cliWrapper : messages.cpxCapture) +
                    ' · ' +
                    (wrapper === undefined
                      ? inherited
                      : graph
                        ? english
                          ? 'Configured'
                          : '已填写'
                        : wrapper
                          ? messages.enabled
                          : messages.disabled)
                  }
                >
                  {graph ? (
                    graphText(messages.cliWrapper, 'cli_wrapper')
                  ) : (
                    <label>
                      <span>{messages.cpxCapture}</span>
                      <select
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
                </Group>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="run-dock">
        <div className="cfg-inner">
          {evidenceConfig && (
            <>
              <div className="cfg-isolation">
                <label className="cfg-check">
                  <input
                    type="radio"
                    name={modeName}
                    ref={isolationRef}
                    checked={evidenceConfig.enabled}
                    aria-describedby={hintId}
                    disabled={evidenceConfig.pending}
                    onChange={() => evidenceConfig.setEnabled(true)}
                  />
                  {evidenceConfig.labels.isolatedRun}
                </label>
                <button
                  type="button"
                  aria-label={evidenceConfig.labels.isolationHelp}
                  aria-haspopup="dialog"
                  onClick={() => isolationHelpDialog.current?.showModal()}
                >
                  <Info />
                </button>
                <label className="cfg-check">
                  <input
                    type="radio"
                    name={modeName}
                    checked={!evidenceConfig.enabled}
                    aria-describedby={hintId}
                    disabled={evidenceConfig.pending}
                    onChange={() => evidenceConfig.setEnabled(false)}
                  />
                  {debugLabel}
                </label>
              </div>
              <p id={hintId} role="status" className={isolationWarning ? 'cfg-warning' : undefined}>
                {isolationWarning ||
                  (evidenceConfig.enabled
                    ? english
                      ? 'Review saved changes before launch. An experiment is saved automatically.'
                      : '核对已保存的改动后在独立工作树运行，结束后自动保存实验。'
                    : english
                      ? 'Changes are written directly to this workspace. No automatic snapshot.'
                      : '运行可能直接修改当前工作区文件，不会自动保存快照。')}
                {isolationWarning && isolationWarning !== evidenceConfig.labels.unsaved && (
                  <button type="button" onClick={openChanges}>
                    {messages.openGit}
                  </button>
                )}
              </p>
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
            </>
          )}
          <div className="cfg-end">
            <div className="run-target" title={detail}>
              {evidenceConfig?.enabled ? <GitBranch /> : <FolderOpen />}
              <div>
                <strong>{target}</strong>
                <span>
                  {graph ? project : agent + ' · ' + detail} ·{' '}
                  {evidenceConfig?.enabled ? (english ? 'Isolated' : '隔离') : messages.currentWorkspace}
                </span>
              </div>
            </div>
            <button
              className="run-action"
              type="button"
              disabled={disabled}
              aria-label={messages.reviewRun}
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              title="⌘ / Ctrl + Enter"
              onClick={review}
            >
              <Play weight="fill" />
              {messages.reviewRun}
            </button>
          </div>
        </div>
      </div>
      <dialog className="workbench-dialog run-confirm" ref={confirmDialog} aria-label={messages.confirmRun}>
        <div className="cfg-header">
          <h2>{messages.confirmRun}</h2>
          <button type="button" aria-label={messages.errorDialogClose} onClick={() => confirmDialog.current?.close()}>
            <X />
          </button>
        </div>
        <div className="cfg-review-body">
          <dl className="cfg-summary">
            {evidenceConfig?.enabled && inputSnapshot && inputSnapshot.paths.length > 0 && (
              <div>
                <dt>{messages.runDetail.inputSnapshot}</dt>
                <dd>
                  <code>{inputSnapshot.base.slice(0, 12)}</code>
                  <p>
                    {english
                      ? 'Saved changes, including untracked files, will be retained in Git. Check for secrets.'
                      : '以下已保存的改动（含未跟踪文件）将保留在 Git 中。请确认不含敏感信息。'}
                  </p>
                  <ul>
                    {inputSnapshot.paths.map(file => (
                      <li key={file}>{file}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
            <div>
              <dt>{graph ? messages.runLabel : messages.runtime}</dt>
              <dd>{graph ? runLabel.trim() || target : RUNTIMES.find(item => item.id === runtime)?.label}</dd>
            </div>
            {graph && (
              <div>
                <dt>{messages.runProgramPath}</dt>
                <dd>{fullPath}</dd>
              </div>
            )}
            {replaySource && (
              <div>
                <dt>{messages.runSource}</dt>
                <dd>{replaySource}</dd>
              </div>
            )}
            <div>
              <dt>{messages.workspace}</dt>
              <dd>{workspacePath}</dd>
            </div>
            <div>
              <dt>{messages.runLocation}</dt>
              <dd>{evidenceConfig?.enabled ? evidenceConfig.labels.isolatedRun : debugLabel}</dd>
            </div>
            <div>
              <dt>{messages.agentRuntime}</dt>
              <dd>{agent}</dd>
            </div>
            <div>
              <dt>{messages.sessionModel}</dt>
              <dd>{sessionModel || inherited}</dd>
            </div>
            <div>
              <dt>Reviewer</dt>
              <dd>{reviewerHint}</dd>
            </div>
          </dl>
          {graph && !evidenceConfig?.enabled && (
            <p>
              {english
                ? 'Unsaved edits to this workflow will be saved before launch.'
                : '若工作流文件有未保存的修改，启动前会先保存该文件。'}
            </p>
          )}
        </div>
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
