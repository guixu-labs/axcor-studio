import { nodeRevision, planNodeRun } from './ideAgentRerun';
import { display } from './ideAgentDisplay';
import { InvalidWorkDirectory, parseExclusiveWorkflow } from '../executionBackend/runEvidence';
import { SubmissionUnknown } from '../executionBackend/http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { git, assertCleanWorkspace } from '../workflowCheckout';
import {
  isAgentWorkflow,
  type AgentRequest,
  type AgentEvent,
  type ToolError,
  type StartReview,
} from '../shared/ideAgent';
import { GRAPH_WORKFLOW_FORMAT, type CreateRunInput } from '../shared/protocol';
import type { Workspace } from '../shared/workspace';
import type { AgentTool } from './ideAgentTurn';

type Submit = (
  input: CreateRunInput,
  commit: string,
  valid: () => Promise<boolean>,
  base?: string,
) => Promise<string>;

async function snapshot(root: string, workflow: string, digest: string) {
  const commit = await git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).catch(() => '');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return 'missing';
  const entry = await git(root, ['ls-tree', '-z', commit, '--', ':(literal)' + workflow]);
  if (!/^100(?:644|755) blob /.test(entry)) return 'untracked';
  await assertCleanWorkspace(root);
  const file = join(await realpath(root), workflow);
  if ((await realpath(file)) !== file) return 'changed';
  const source = await readFile(file);
  if (createHash('sha256').update(source).digest('hex') !== digest) return 'changed';
  if (source.length > 2 * 1024 * 1024) return 'oversize';
  try {
    const config = parseExclusiveWorkflow(source.toString());
    if (
      typeof config?.workflow !== 'string' ||
      !config.workflow.trim() ||
      !Array.isArray(config.nodes) ||
      !config.nodes.length ||
      !config.nodes.every(node => typeof node?.id === 'string' && node.id.trim())
    )
      return 'invalid';
  } catch (error) {
    return error instanceof InvalidWorkDirectory ? 'directory' : 'invalid';
  }
  return commit;
}

export function workflowStart(
  workspace: Workspace,
  request: AgentRequest,
  emit: (event: AgentEvent) => void,
  submit: Submit,
  current: () => boolean = () => true,
  selectControl?: (id: string) => Promise<StartReview['control']>,
) {
  const { workflow, start, english } = request;
  const token = randomUUID();
  let consumed = false;
  let stale = false;
  let answer: ((approved: boolean) => void) | undefined;
  function decide(key: string, approved: boolean) {
    if (key !== token || !answer) return;
    answer(approved === true);
    answer = undefined;
  }
  function block(zh: string, en: string): ToolError {
    return { state: 'failed', error: 'failed', message: english ? en : zh };
  }
  function changes(zh: string, en: string): ToolError {
    return { ...block(zh, en), action: 'changes' };
  }
  const expired = () =>
    block(
      '启动确认已失效，请检查文件、提交和参数后重新请求。',
      'Approval expired. Check files, commit and options and ask again.',
    );
  const tool: AgentTool = {
    name: 'start_current_workflow',
    description:
      'Request Studio approval for an isolated local run of the active workflow. Only on explicit request.',
    parameters: {},
    effect: 'confirm',
    async execute({ node_id, before }, signal) {
      if (consumed) return { state: 'failed', error: 'denied' };
      consumed = true;
      if (workspace.kind !== 'local')
        return block(
          '仅支持本地 Git 隔离启动。远程工作空间可查询运行。',
          'Open a local Git workspace to start. Remote queries remain available.',
        );
      if (!isAgentWorkflow(workflow) || !start || !/\.ya?ml$/i.test(workflow))
        return block('请在工作台打开 YAML 工作流文件。', 'Open a YAML workflow in Workbench.');
      if (start.dirty !== false) return block('请先保存所有未保存的文件。', 'Save all edited files first.');
      if (stale) return expired();
      const { root } = workspace;
      const check = () => snapshot(root, workflow, start.digest).catch(() => 'dirty');
      const commit = await check();
      if (signal.aborted || !current()) return 'cancelled';
      if (stale || commit === 'changed') return expired();
      if (commit === 'invalid')
        return block(
          '请打开有效的 Graph YAML，包含 workflow 名称和带 id 的 nodes。',
          'Open a Graph YAML with a workflow name and nodes with IDs.',
        );
      if (commit === 'oversize')
        return block('请将工作流文件减小至 2 MiB 以内。', 'Reduce the workflow file to 2 MiB or less.');
      if (commit === 'directory')
        return block(
          '请将工作流 work_dir 留空或设为「.」并提交修改。',
          'Set work_dir to "." or leave it empty and commit.',
        );
      if (commit === 'missing')
        return changes('请初始化 Git 仓库并创建首次提交。', 'Initialize Git and create an initial commit.');
      if (commit === 'untracked')
        return changes(
          '请将工作流入口作为普通文件加入 Git 并提交。',
          'Add and commit the workflow as a regular file.',
        );
      if (commit === 'dirty')
        return changes(
          '工作空间有未提交的变更。请先提交或用 Git stash 收起变更，再重新请求启动。',
          'Commit or stash changes and check the working tree.',
        );
      let plan: ReturnType<typeof planNodeRun> | undefined;
      if (node_id !== undefined) {
        try {
          plan = planNodeRun(request.source ?? '', start.digest, node_id);
        } catch {
          return block(
            '无法确定局部运行范围。请检查目标节点、依赖和回滚配置，动态子图或别名请使用完整运行。',
            'Check the target, dependencies and rollback settings. Use a full run for subgraphs or aliases.',
          );
        }
      }
      const control = before === undefined ? undefined : await selectControl?.(before);
      if (before === 'baseline' && !control)
        return block(
          '当前工作流没有可用于验证的个人基线。请在实验列表选择已完成且有评分的本地完整运行作为基线。',
          'Set a scored, completed local full run as this workflow’s personal baseline in Experiments.',
        );
      if (before !== undefined && !control)
        return block(
          '请从当前工作流的本地实验中选择一次已完成、有评分的完整运行作为对照。',
          'Choose a completed, scored local full run of this workflow as the control.',
        );
      if (signal.aborted || !current()) return 'cancelled';
      if (stale) return expired();
      const { params, maxParallel } = start;
      const label = plan
        ? (english ? 'Verify · ' : '验证 · ') + plan.scope.target + ' · ' + workflow.split('/').pop()
        : start.label;
      const input: CreateRunInput = {
        workflowId: workflow,
        workspacePath: root,
        workspaceId: workspace.id,
        runtime: 'workflow',
        programPath: workflow,
        format: GRAPH_WORKFLOW_FORMAT,
        label,
        params,
        maxParallel,
        evidence: {},
      };
      const visible = Object.entries({ label, maxParallel, ...params }).map(([key, value]) => {
        if (key === 'variables' && value)
          return [
            key,
            Object.fromEntries(Object.keys(JSON.parse(String(value))).map(name => [display(name), '••••'])),
          ];
        if (typeof value === 'string') return [key, /prompt|goal/.test(key) ? '••••' : display(value)];
        return [key, value];
      });
      const parameters = JSON.stringify(Object.fromEntries(visible), null, 2);
      const approved = await new Promise<boolean>(resolve => {
        answer = resolve;
        signal.addEventListener('abort', () => decide(token, false), { once: true });
        emit({ type: 'review', control, token, root, workflow, commit, parameters, scope: plan?.scope });
      });
      if (signal.aborted || !current()) return 'cancelled';
      if (stale) return expired();
      if (!approved) return 'declined';
      const valid = async () => (await check()) === commit && !stale && !signal.aborted && current();
      if (!(await valid())) return expired();
      try {
        const revision = plan ? await nodeRevision(root, workflow, commit, request.source!, plan.yaml) : commit;
        if (plan && !(await valid())) return expired();
        const runId = await submit(input, revision, valid, revision !== commit ? commit : undefined);
        emit({ type: 'receipt', workspaceId: workspace.id, runId, nodeId: plan?.scope.target });
        if (plan) return JSON.stringify({ accepted: runId, node_id: node_id, verification: 'pending' });
        if (control)
          return JSON.stringify({ accepted: runId, comparison: 'pending in Studio, do not poll or restart' });
        return { accepted: runId };
      } catch (error) {
        if (error instanceof InvalidWorkDirectory)
          return block(
            '未提交运行。请将工作流 work_dir 留空或设为「.」，提交修改并重新确认。',
            'Set work_dir to "." or leave it empty. Commit the change and confirm again.',
          );
        if (error instanceof SubmissionUnknown)
          return block(
            '启动结果不确定，请先核对运行列表，避免重复启动。',
            'Submission uncertain. Check the run list before trying again.',
          );
        return block(
          '未提交运行，请检查工作空间和 Axcor 连接并重新确认。',
          'Check the workspace and Axcor connection and confirm again.',
        );
      }
    },
  };
  const rerun: AgentTool = {
    ...tool,
    name: 'rerun_workflow_node',
    parameters: { node_id: { type: 'string' } },
    description:
      'Only on explicit request, verify one node from the committed active Graph in a fresh isolated run. ' +
      'Reruns all transitive prerequisites, no old outputs or downstream nodes. Requires approval. ' +
      'Never fall back to a full run. Acceptance is pending, use verify_workflow_node to check the result.',
  };
  const optimize: AgentTool = {
    ...tool,
    name: 'verify_workflow_optimization',
    parameters: { before: { type: 'string' } },
    description:
      'Only when explicitly asked to run and compare an optimization. Use list_workflow_experiments ' +
      'to select an eligible_control experiment_id as before. For a personal baseline use before="baseline" ' +
      'after get_workflow_baseline. Ask if ambiguous. ' +
      'Requires approval for one isolated full run of the committed workflow and Insight import for scoring. ' +
      'Studio will track and compare outside chat. Never claim improvement on acceptance or retry a launch.',
  };
  return {
    tool,
    optimize,
    rerun,
    decide,
    invalidate() {
      stale = true;
      decide(token, false);
    },
  };
}
