import { workflowStart } from './ideAgentStart';
import { ipcMain, type WebContents, type IpcMainInvokeEvent } from 'electron';
import type { Workspace } from '../shared/workspace';
import { isAgentWorkflow, type AgentEvent, type AgentRequest, type TurnStatus } from '../shared/ideAgent';
import { agentModel } from './ideAgentModel';
import { runAgentTurn, type AgentTool } from './ideAgentTurn';

function toolsFor(workspace: Workspace | undefined): AgentTool[] {
  return [
    {
      name: 'describe_workspace',
      description: 'Report the current Studio execution environment without paths or credentials.',
      effect: 'read',
      parameters: {},
      async execute() {
        return workspace?.kind === 'ssh' && workspace.config.container ? 'docker' : (workspace?.kind ?? 'none');
      },
    },
  ];
}
export function registerAgent(sender: () => WebContents | undefined, workspace: () => Workspace | undefined) {
  let active: { id: string; controller: AbortController; start: ReturnType<typeof workflowStart> } | undefined;
  const histories = new Map<string, unknown[][]>();
  function authorize(event: IpcMainInvokeEvent) {
    if (event.sender !== sender() || event.senderFrame !== event.sender.mainFrame) throw Error('Forbidden');
  }
  ipcMain.handle('ide-agent:read', event => {
    authorize(event);
    return agentModel.read();
  });
  ipcMain.handle('ide-agent:test-save', async (event, draft) => {
    authorize(event);
    const saved = await agentModel.testAndSave(draft);
    if (typeof saved !== 'string') {
      active?.controller.abort();
      histories.clear();
    }
    return saved;
  });
  ipcMain.handle('ide-agent:decide', (event, id, token, approved) => {
    authorize(event);
    if (active && active.id === id) active.start.decide(token, approved);
  });
  ipcMain.handle('ide-agent:invalidate', (event, id) => {
    authorize(event);
    if (active && active.id === id) active.start.invalidate();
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
    const controller = new AbortController();
    const { id, prompt } = request;

    const cancel = () => controller.abort();
    const owner = event.sender;
    const current = () => owner === sender() && target === workspace() && !controller.signal.aborted;
    const emit = (chunk: AgentEvent) => {
      if (current()) owner.send('ide-agent:event', id, chunk);
    };
    const start = workflowStart(target, request, emit, undefined, current);
    active = { id, controller, start };
    owner.once('destroyed', cancel);
    owner.once('did-start-loading', cancel);
    try {
      const next = await runAgentTurn(prompt, {
        history: histories.get(target.id),
        context: {
          workspace: target.root.split(/[\\/]/).filter(Boolean).at(-1) ?? '/',
          environment: target.kind === 'ssh' && target.config.container ? 'docker' : target.kind,
          workflow: request.workflow,
        },
        signal: controller.signal,
        current,
        tools: toolsFor(target),
        stream: agentModel.stream,
        emit,
        start: start.tool,
      });
      if (!current()) return 'cancelled';
      histories.set(target.id, next);
      return 'done';
    } catch (error) {
      if (!current()) return 'cancelled';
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
