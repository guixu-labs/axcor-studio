import { monitorOptimization, optimizationControl } from './ideAgentOptimization';
import { experimentQueries, personalBaseline, type ReadBaseline } from './ideAgentExperiments';
import type { RelatedProposal } from './ideAgentRelatedPatch';
import type { AgentTool } from './ideAgentTurn';
import { fileReader } from './ideAgentRelated';
import { workflowPatch } from './ideAgentPatch';
import type { PatchReview } from '../shared/ideAgent';
import { workflowQueries } from './ideAgentWorkflow';
import { getWorkflowRun, runQueries } from './ideAgentRuns';
import type { WorkspaceManager } from '../workspaceManager';
import { ExecutionBackendApiError } from '../executionBackend/api';
import {
  executionWorkspaceSignal,
  getWorkflowRunDetails,
  backendRequest,
  isRemoteBackend,
  submitLocalWorkflow,
} from '../executionBackend/http';
import { workflowStart } from './ideAgentStart';
import type { RunEvidenceCollector } from '../executionBackend/runEvidence';
import { MessageChannelMain, ipcMain, type WebContents, type IpcMainInvokeEvent } from 'electron';
import type { Workspace } from '../shared/workspace';
import { isAgentWorkflow, type AgentEvent, type AgentRequest, type TurnStatus } from '../shared/ideAgent';
import { agentModel } from './ideAgentModel';
import { IncompleteReply, runAgentTurn } from './ideAgentTurn';
import { collaborationTool, decisionTool } from './ideAgentCollaboration';
import type { CollaborationProposal } from '../shared/collaborationChat';

export function registerAgent(
  sender: () => WebContents | undefined,
  workspace: () => Workspace | undefined,
  evidence: RunEvidenceCollector,
  manager: Pick<WorkspaceManager, 'prepareRun' | 'rememberWorkflowVersion' | 'read'>,
  scoreOptimization: (
    event: IpcMainInvokeEvent,
    workspaceId: string,
    runId: string,
    createdAt: string,
  ) => Promise<void>,
) {
  let active:
    | {
        id: string;
        controller: AbortController;
        start: ReturnType<typeof workflowStart>;
        files: ReturnType<typeof fileReader>;
      }
    | undefined;
  const histories = new Map<string, unknown[][]>();
  function authorize(event: IpcMainInvokeEvent) {
    if (event.sender !== sender() || event.senderFrame !== event.sender.mainFrame) throw Error('Forbidden');
  }
  let pendingPatch: RelatedProposal | undefined;
  ipcMain.handle('ide-agent:resolve-related-patch', async (event, token) => {
    authorize(event);
    const proposal = pendingPatch;
    if (!proposal || proposal.review.token !== token) throw Error('Preview expired');
    pendingPatch = undefined;
    return proposal.resolve();
  });
  ipcMain.handle('ide-agent:verify-node', async (event, workspaceId, runId, nodeId) => {
    authorize(event);
    const target = workspace();
    if (!target || target.id !== workspaceId || typeof runId !== 'string' || typeof nodeId !== 'string' || !nodeId)
      throw Error('Invalid verification request');
    const tool = getWorkflowRun(target, evidence, [], 'verify_workflow_node');
    const result = await tool.execute({ run_id: runId, node_id: nodeId }, AbortSignal.timeout(15000));
    if (target !== workspace() || typeof result !== 'object' || !('verification' in result))
      throw Error('Result unavailable');
    return result;
  });
  ipcMain.handle('ide-agent:read', event => {
    authorize(event);
    return agentModel.read();
  });
  ipcMain.handle('ide-agent:reveal-key', (event, endpoint: string) => {
    authorize(event);
    return agentModel.revealKey(endpoint);
  });
  ipcMain.handle('ide-agent:test-save', async (event, draft) => {
    authorize(event);
    const saved = await agentModel.testAndSave(draft);
    if (typeof saved !== 'string') {
      active?.controller.abort();
      histories.clear();
      pendingPatch = undefined;
    }
    return saved;
  });
  ipcMain.handle('ide-agent:decide', (event, id, token, approved) => {
    authorize(event);
    if (active && active.id === id) {
      active.start.decide(token, approved);
      active.files.decide(token, approved);
    }
  });
  ipcMain.handle('ide-agent:invalidate', (event, id) => {
    authorize(event);
    if (active && active.id === id) {
      active.start.invalidate();
      active.files.invalidate();
    }
  });
  ipcMain.handle('ide-agent:stop', (event, id) => {
    authorize(event);
    if (active && id === active.id) active.controller.abort();
  });
  ipcMain.handle('ide-agent:send', async (event, request: AgentRequest): Promise<TurnStatus> => {
    authorize(event);
    const target = workspace();
    if (
      !target ||
      !request ||
      (request.workflow !== undefined && !isAgentWorkflow(request.workflow)) ||
      typeof request.id !== 'string' ||
      request.id.length > 64 ||
      typeof request.prompt !== 'string' ||
      !request.prompt.trim() ||
      request.prompt.length > 4000 ||
      request.workspaceId !== target?.id
    )
      return 'invalid';
    if (active) return 'busy';
    pendingPatch = undefined;
    const controller = new AbortController();
    const { id, prompt } = request;

    const cancel = () => controller.abort();
    const owner = event.sender;
    const current = () => owner === sender() && target === workspace() && !controller.signal.aborted;
    const emit = (chunk: AgentEvent) => {
      if (current() || (chunk.type === 'receipt' && owner === sender() && !owner.isDestroyed()))
        owner.send('ide-agent:event', id, chunk);
    };
    const readBaseline: ReadBaseline = (project, workflow) =>
      new Promise((resolve, reject) => {
        const { port1, port2 } = new MessageChannelMain();
        const fail = () => {
          cleanup();
          reject(Error('Baseline unavailable'));
        };
        const timer = setTimeout(fail, 5000);
        function cleanup() {
          clearTimeout(timer);
          controller.signal.removeEventListener('abort', fail);
          port1.close();
        }
        if (!current()) return fail();
        controller.signal.addEventListener('abort', fail, { once: true });
        port1.once('message', ({ data }) => {
          if (!current() || data === null) return fail();
          cleanup();
          resolve(data.selected);
        });
        port1.start();
        owner.postMessage('ide-agent:baseline', { project, workflow }, [port2]);
      });
    let control: ReturnType<typeof optimizationControl>;
    const start = workflowStart(
      target,
      request,
      emit,
      async (input, commit, valid, base) => {
        const prepared = await manager.prepareRun(input);
        if (!current() || isRemoteBackend()) throw Error('Approval expired');
        const list = await backendRequest<{ runs: unknown[] }>('GET', '/api/v1/runs');
        if (!Array.isArray(list?.runs) || !current()) throw Error('Cannot verify the local controller');
        let directory = '';
        const workspaceSignal = executionWorkspaceSignal();
        const runId = await evidence.start(
          prepared,
          async (isolated, _, version) => {
            try {
              if (!current() || isRemoteBackend() || version.commit !== commit) throw Error();
              await manager.rememberWorkflowVersion(isolated.workspacePath!, isolated.programPath!, version);
              await manager.prepareRun(input);
              if (!(await valid()) || isRemoteBackend()) throw Error();
            } catch {
              throw new ExecutionBackendApiError(409, 'Approval expired');
            }
            directory = isolated.workspacePath!;
            return submitLocalWorkflow(isolated, () => emit({ type: 'receipt', workspaceId: target.id }));
          },
          undefined,
          commit,
          base,
        );
        if (control) {
          const available = () =>
            !owner.isDestroyed() && owner === sender() && target === workspace() && !isRemoteBackend();
          void monitorOptimization({
            control,
            runId,
            root: target.root,
            directory,
            commit,
            evidence,
            current: available,
            signal: AbortSignal.any([workspaceSignal, AbortSignal.timeout(30 * 60 * 1000)]),
            getRun: async () => (await getWorkflowRunDetails(runId)).run,
            score: createdAt => scoreOptimization(event, target.id, runId, createdAt),
            emit: result => {
              if (!owner.isDestroyed() && owner === sender())
                owner.send('ide-agent:event', id, { type: 'optimization', workspaceId: target.id, runId, ...result });
            },
          });
        }
        return runId;
      },
      current,
      async before => {
        const rows = await evidence.listExperiments(target.root);
        if (before === 'baseline') {
          const selected = await personalBaseline(rows, request.workflow!, readBaseline);
          control = selected
            ? optimizationControl([selected], request.workflow!, selected.experimentId, true)
            : undefined;
        } else control = optimizationControl(rows, request.workflow!, before);
        if (control)
          return {
            id: control.experimentId,
            createdAt: control.runCreatedAt,
            score: control.scoreSnapshot.total,
            baselineScoredAt: control.baselineScoredAt,
          };
      },
    );
    const files = fileReader(target, request, file => manager.read(target.id, file, true), emit, current);
    active = { id, controller, start, files };
    owner.once('destroyed', cancel);
    owner.once('did-start-loading', cancel);
    try {
      let patch: PatchReview | undefined;
      let related: RelatedProposal | undefined;
      let collaboration: CollaborationProposal | undefined;
      const propose = (value: CollaborationProposal) => {
        collaboration = value;
      };
      const singlePreview = (tool: AgentTool): AgentTool => ({
        ...tool,
        async execute(input, signal) {
          if (patch || related || collaboration) return 'A preview already exists for this turn.';
          return tool.execute(input, signal);
        },
      });
      const paired = target.kind === 'local' && process.env.AXCOR_COLLABORATION_HOME;
      const next = await runAgentTurn(prompt, {
        history: histories.get(target.id),
        context: {
          workspace: target.root.split(/[\\/]/).filter(Boolean).at(-1) ?? '/',
          environment: target.kind === 'ssh' && target.config.container ? 'docker' : target.kind,
          workflow: request.workflow,
        },
        signal: controller.signal,
        current,
        tools: [
          ...runQueries(target, evidence, request.displayedRunIds),
          ...workflowQueries(request, files.allowed),
          ...experimentQueries(target, request, evidence, readBaseline),
          ...(paired && request.workflow ? [singlePreview(collaborationTool(prompt, propose))] : []),
          ...(paired && request.pendingDecision === true ? [singlePreview(decisionTool(propose))] : []),
          singlePreview(
            workflowPatch(request, value => {
              patch = value;
            }),
          ),
          singlePreview(
            files.patch(value => {
              related = value;
            }),
          ),
        ],
        stream: agentModel.stream,
        emit,
        start: start.tool,
        rerun: start.rerun,
        optimize: target.kind === 'local' && request.workflow ? start.optimize : undefined,
        file: files.tool,
      });
      if (!current()) return 'cancelled';
      histories.set(target.id, next);
      if (collaboration) emit(collaboration);
      if (patch) emit(patch);
      if (related) {
        pendingPatch = related;
        emit(related.review);
      }
      // The invoke reply may overtake the last streamed events. Mark their end on the same IPC channel.
      owner.send('ide-agent:drained', id);
      return 'done';
    } catch (error) {
      if (!current()) return 'cancelled';
      if (error instanceof IncompleteReply) {
        histories.set(target.id, error.history);
        owner.send('ide-agent:drained', id);
        return 'truncated';
      }
      if (error instanceof Error) {
        switch (error.message) {
          case 'duplicate':
          case 'limit':
          case 'timeout':
          case 'auth':
          case 'storage':
          case 'invalid':
          case 'network':
            return error.message;
        }
      }
      return 'protocol';
    } finally {
      owner.removeListener('destroyed', cancel);
      owner.removeListener('did-start-loading', cancel);
      active = undefined;
    }
  });
}
