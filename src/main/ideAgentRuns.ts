import { diagnose } from './ideAgentDiagnostics';
import { display } from './ideAgentDisplay';
import type { AgentRun } from '../shared/ideAgent';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import {
  ExecutionBackendApiError,
  mapRun,
  type BackendRun,
  type BackendRunListResponse,
} from '../executionBackend/api';
import { validRunId, backendRequest, getWorkflowRunDetails, isRemoteBackend } from '../executionBackend/http';
import type { RunEvidenceCollector } from '../executionBackend/runEvidence';
import type { Workspace } from '../shared/workspace';
import { RUN_EVIDENCE_WORKTREES } from '../workflowCheckout';
import type { AgentTool } from './ideAgentTurn';

type Evidence = Pick<RunEvidenceCollector, 'read'>;

export function runQueries(workspace: Workspace, evidence: Evidence, previous: string[] = []) {
  const displayed = Array.isArray(previous) ? previous.slice(0, 10) : [];
  return [
    listWorkflowRuns(workspace, evidence, displayed),
    getWorkflowRun(workspace, evidence, displayed),
    getWorkflowRun(workspace, evidence, displayed, 'get_workflow_nodes'),
    getWorkflowRun(workspace, evidence, displayed, 'get_node_logs'),
    getWorkflowRun(workspace, evidence, displayed, 'verify_workflow_node'),
  ];
}
function requireConnection(workspace: Workspace) {
  if (isRemoteBackend() !== (workspace.kind === 'ssh') || (workspace.kind === 'ssh' && !workspace.connected))
    throw Error('disconnected');
}
export async function workspaceRunFilter(workspace: Workspace, evidence: Evidence) {
  const root = workspace.kind === 'local' ? await realpath(workspace.root) : workspace.root;
  const storage =
    workspace.kind === 'local'
      ? await realpath(RUN_EVIDENCE_WORKTREES).catch(() => RUN_EVIDENCE_WORKTREES)
      : undefined;
  return async (run: BackendRun) => {
    if (
      run?.kind !== 'workflow' ||
      !run.work_dir ||
      typeof run.work_dir !== 'string' ||
      !validRunId(run.run_id) ||
      typeof run.created_at !== 'string' ||
      !Number.isFinite(Date.parse(run.created_at))
    )
      return false;
    if (!storage || !path.relative(storage, run.work_dir).startsWith('workflow-'))
      return run.work_dir === workspace.root;
    const report = await evidence.read(workspace.root, run.run_id, run.created_at).catch(() => undefined);
    return (
      report?.workspaceRoot === root &&
      report.runId === run.run_id &&
      report.runCreatedAt === run.created_at &&
      (!report.executionDirectory || report.executionDirectory === run.work_dir)
    );
  };
}

export function summarizeRun(record: BackendRun): AgentRun {
  const { id, workflowId, status, createdAt } = mapRun(record);
  return { id, name: path.win32.basename(display(workflowId)).slice(0, 120), status, createdAt };
}

export function listWorkflowRuns(workspace: Workspace, evidence: Evidence, displayed: string[] = []): AgentTool {
  return {
    name: 'list_workflow_runs',
    description: 'List up to 10 most recent workflow runs in this workspace, newest first.',
    effect: 'read',
    parameters: {},
    async execute(_, signal) {
      requireConnection(workspace);
      const { runs } = await backendRequest<BackendRunListResponse>('GET', '/api/v1/runs');
      const belongs = await workspaceRunFilter(workspace, evidence);
      const visible: BackendRun[] = [];
      for (const run of runs) {
        signal.throwIfAborted();
        if (await belongs(run)) visible.push(run);
      }
      visible.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      const runsToDisplay = visible.slice(0, 10).map(summarizeRun);
      displayed.splice(0, displayed.length, ...runsToDisplay.map(run => run.id));
      return runsToDisplay;
    },
  };
}

export function getWorkflowRun(
  workspace: Workspace,
  evidence: Evidence,
  displayedRunIds: string[] = [],
  name: 'get_workflow_run' | 'get_workflow_nodes' | 'get_node_logs' | 'verify_workflow_node' = 'get_workflow_run',
): AgentTool {
  const missing = name === 'get_workflow_run' ? [] : 'Run not found in workspace';
  const parameters: AgentTool['parameters'] = { run_id: { type: 'string' } };
  const descriptions = {
    verify_workflow_node:
      'Check node_id in one run. Only passed confirms this node, not downstream or other runs. ' +
      'Use get_node_logs for failures. Never resubmit the run to check its result.',
    get_workflow_run: 'Read current workflow status.',
    get_workflow_nodes: 'Inspect executed Graph nodes, failures, attempts and elapsed time.',
    get_node_logs:
      'Read filtered Graph events for node_id, newest first. attempt="all" or explicit number ' +
      '(excludes untagged events). offset="0" initially, then skip returned matches. partial means scan incomplete.',
  };
  if (name === 'verify_workflow_node') parameters.node_id = { type: 'string' };
  if (name === 'get_node_logs')
    for (const key of ['node_id', 'attempt', 'offset']) parameters[key] = { type: 'string' };
  return {
    name,
    description:
      descriptions[name] +
      ' Use exact run_id for explicit IDs. For positions in the last displayed ' +
      'list use #1, #2, etc. Never refresh the list to resolve a reference. If ambiguous, use ? and ask the user ' +
      'to choose an ID or position. [] means not found in this workspace.',
    effect: 'read',
    parameters,
    async execute(input, signal) {
      let id = input.run_id;
      if (id === '?') return 'clarify';
      if (id.startsWith('#')) {
        const position = /^#([1-9]|10)$/.exec(id);
        if (!position || !Array.isArray(displayedRunIds)) return 'clarify';
        id = displayedRunIds[Number(position[1]) - 1];
        if (typeof id !== 'string') return 'clarify';
      }
      if (!validRunId(id)) return missing;
      requireConnection(workspace);
      let run: BackendRun;
      try {
        ({ run } = await getWorkflowRunDetails(id));
      } catch (error) {
        if (error instanceof ExecutionBackendApiError && error.status === 404) return missing;
        throw error;
      }
      const belongs = await workspaceRunFilter(workspace, evidence);
      if (run?.run_id !== id || !(await belongs(run))) return missing;
      if (name === 'get_workflow_run') return [summarizeRun(run)];
      return diagnose(run, input, () => {
        signal.throwIfAborted();
        requireConnection(workspace);
      });
    },
  };
}
