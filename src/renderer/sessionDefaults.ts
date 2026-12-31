import { parse } from 'yaml';
import { REVIEWER_THINKING_MODES, type SessionStartOptions } from '../shared/protocol';

export const AGENT_RUNTIME_OPTIONS = [
  { id: 'claude_sdk', label: 'Claude SDK' },
  { id: 'claude_cli', label: 'Claude CLI' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'codex_cli', label: 'Codex CLI' },
];

export const sessionConfigFile = 'workflow-controller.yaml';

export interface SessionForm extends SessionStartOptions {
  runtime: string;
  model: string;
  prompt: string;
  systemPrompt: string;
  maxIterations: string;
  handoffThreshold?: number;
  hasSessionFile?: boolean;
  reviewerEnabled: boolean;
}

function mapping(value: unknown): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a YAML mapping.');
  return value as Record<string, unknown>;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const positive = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

export function sessionDefaults(source: string): SessionForm {
  const config = mapping(parse(source, { prettyErrors: false }));
  const loop = mapping(config.loop);
  const reviewer = mapping(config.reviewer);
  const mode = REVIEWER_THINKING_MODES.find(item => item === reviewer.thinking_mode);
  const legacy = reviewer.thinking_enabled;
  const runtime = text(config.runtime);
  return {
    runtime: AGENT_RUNTIME_OPTIONS.some(option => option.id === runtime) ? runtime : 'claude_sdk',
    model: text(config.model).trim(),
    handoffThreshold: typeof config.context_threshold_pct === 'number' ? config.context_threshold_pct : undefined,
    prompt: text(config.starting_prompt),
    systemPrompt: text(config.system_prompt),
    maxIterations: positive(loop.max_iterations)?.toString() ?? '',
    evaluator: text(loop.evaluator).trim() || undefined,
    cli_wrapper: config.cli_wrapper === 'cpx' ? 'cpx' : '',
    reviewerEnabled: reviewer.enabled === true,
    reviewer_model: text(reviewer.model).trim() || undefined,
    reviewer_task_goal: text(reviewer.task_goal),
    reviewer_thinking_mode: mode ?? (typeof legacy === 'boolean' ? (legacy ? 'enabled' : 'disabled') : undefined),
    reviewer_thinking_budget_tokens: positive(reviewer.thinking_budget_tokens),
  };
}

export async function readSessionDefaults(workspaceId: string): Promise<SessionForm> {
  const root = await window.workbench.listTree(workspaceId, '');
  if (!root.some(node => node.path === sessionConfigFile && node.type === 'file')) return sessionDefaults('');
  const file = await window.workbench.readFile(workspaceId, sessionConfigFile);
  return { ...sessionDefaults(file.content), hasSessionFile: true };
}
