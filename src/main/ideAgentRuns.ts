import type { AgentRun } from '../shared/ideAgent';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { mapRun, type BackendRun, type BackendRunListResponse } from '../executionBackend/api';
import { backendRequest, isRemoteBackend } from '../executionBackend/http';
import type { RunEvidenceCollector } from '../executionBackend/runEvidence';
import type { Workspace } from '../shared/workspace';
import { RUN_EVIDENCE_WORKTREES } from '../workflowCheckout';
import type { AgentTool } from './ideAgentTurn';

type Evidence = Pick<RunEvidenceCollector, 'read'>;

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
      typeof run.run_id !== 'string' ||
      !/^[\w-][\w.-]{0,255}$/.test(run.run_id) ||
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
  return { id, name: path.win32.basename(workflowId).slice(0, 120), status, createdAt };
}

export function listWorkflowRuns(workspace: Workspace, evidence: Evidence): AgentTool {
  return {
    name: 'list_workflow_runs',
    description: 'List up to 10 most recent workflow runs in this workspace, newest first.',
    effect: 'read',
    parameters: {},
    async execute(_, signal) {
      if (isRemoteBackend() !== (workspace.kind === 'ssh') || (workspace.kind === 'ssh' && !workspace.connected))
        throw Error('disconnected');
      const { runs } = await backendRequest<BackendRunListResponse>('GET', '/api/v1/runs');
      const belongs = await workspaceRunFilter(workspace, evidence);
      const visible: BackendRun[] = [];
      for (const run of runs) {
        signal.throwIfAborted();
        if (await belongs(run)) visible.push(run);
      }
      visible.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      return JSON.stringify(visible.slice(0, 10).map(summarizeRun));
    },
  };
}
