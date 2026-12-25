import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import type { CollaborationBridge, CollaborationTaskInput, CollaboratorAgentConfig } from '../shared/collaboration';
import type { Workspace } from '../shared/workspace';
import { CollaborationService } from '../collaboration/collaborationService';
import { CollaborationTaskStore } from '../collaboration/taskStore';

export function registerCollaboration(
  sender: () => WebContents | undefined,
  workspace: () => Workspace | undefined,
): void {
  let activeRoot: string | undefined;
  let service: CollaborationService | undefined;

  const authorize = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== sender() || event.senderFrame !== event.sender.mainFrame) throw new Error('Forbidden');
  };

  const currentService = (): CollaborationService => {
    const target = workspace();
    if (!target || target.kind !== 'local') throw new Error('Collaboration currently requires a local workspace.');
    if (target.root !== activeRoot || !service) {
      activeRoot = target.root;
      service = new CollaborationService(new CollaborationTaskStore(target.root));
    }
    return service;
  };

  ipcMain.handle('collaboration:list', (event): ReturnType<CollaborationBridge['list']> => {
    authorize(event);
    return currentService().list();
  });
  ipcMain.handle('collaboration:get', (event, taskId: string): ReturnType<CollaborationBridge['get']> => {
    authorize(event);
    return currentService().get(taskId);
  });
  ipcMain.handle('collaboration:create', async (event, input: CollaborationTaskInput) => {
    authorize(event);
    const current = workspace();
    if (!current || current.kind !== 'local' || input?.source?.workspaceId !== current.id)
      throw new Error('Collaboration task workspace does not match the active workspace.');
    return currentService().create(input);
  });
  ipcMain.handle(
    'collaboration:approve-and-send',
    (event, taskId: string, config: CollaboratorAgentConfig): ReturnType<CollaborationBridge['approveAndSend']> => {
      authorize(event);
      return currentService().approveAndSend(taskId, config);
    },
  );
  ipcMain.handle('collaboration:cancel', (event, taskId: string): ReturnType<CollaborationBridge['cancel']> => {
    authorize(event);
    return currentService().cancel(taskId);
  });
  ipcMain.handle(
    'collaboration:capture-snapshot',
    (event, taskId: string): ReturnType<CollaborationBridge['captureSnapshot']> => {
      authorize(event);
      return currentService().captureSnapshot(taskId);
    },
  );
}
