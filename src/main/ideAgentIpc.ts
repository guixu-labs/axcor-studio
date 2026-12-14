import { ipcMain, type WebContents, type IpcMainInvokeEvent } from 'electron';
import type { Workspace } from '../shared/workspace';
import type { AgentRequest, TurnStatus } from '../shared/ideAgent';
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
  let active: { id: string; controller: AbortController } | undefined;
  let history: unknown[][] = [];
  let scope: Workspace | undefined;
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
      history = [];
    }
    return saved;
  });
  ipcMain.handle('ide-agent:stop', (event, id) => {
    authorize(event);
    if (active && id === active.id) active.controller.abort();
  });
  ipcMain.handle('ide-agent:send', async (event, request: AgentRequest): Promise<TurnStatus> => {
    authorize(event);
    const target = workspace();
    if (
      !request ||
      typeof request.id !== 'string' ||
      request.id.length > 64 ||
      typeof request.prompt !== 'string' ||
      !request.prompt.trim() ||
      request.prompt.length > 4000 ||
      request.workspaceId !== target?.id
    )
      return 'invalid';
    if (active) return 'busy';
    if (scope !== target) {
      history = [];
      scope = target;
    }
    const controller = new AbortController();
    const { id, prompt } = request;
    active = { id, controller };
    const cancel = () => controller.abort();
    const owner = event.sender;
    const current = () => owner === sender() && target === workspace() && !controller.signal.aborted;
    owner.once('destroyed', cancel);
    owner.once('did-start-loading', cancel);
    try {
      const next = await runAgentTurn(prompt, {
        history,
        signal: controller.signal,
        current,
        tools: toolsFor(target),
        stream: agentModel.stream,
        emit: chunk => {
          if (current()) owner.send('ide-agent:event', id, chunk);
        },
      });
      if (!current()) return 'cancelled';
      history = next;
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
