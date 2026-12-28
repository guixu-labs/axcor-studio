import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { needsInterface } from '../shared/collaboration';
import type {
  CollaborationBridge,
  CollaborationDraft,
  CollaborationTask,
  CompatibilityDecision,
  InterfaceReply,
} from '../shared/collaboration';
import type { Workspace } from '../shared/workspace';
import { CollaborationService } from '../collaboration/collaborationService';
import { CollaborationTaskStore } from '../collaboration/taskStore';
import { TaskMonitor } from '../collaboration/taskMonitor';

export function registerCollaboration(
  sender: () => WebContents | undefined,
  workspace: () => Workspace | undefined,
): void {
  let activeWorkspaceId: string | undefined;
  let service: CollaborationService | undefined;
  let monitor: TaskMonitor | undefined;
  let window: WebContents | undefined;

  const authorize = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== sender() || event.senderFrame !== event.sender.mainFrame) throw new Error('Forbidden');
  };

  const currentService = (): CollaborationService => {
    const target = workspace();
    if (!target || target.kind !== 'local') throw new Error('Collaboration currently requires a local workspace.');
    if (target.id !== activeWorkspaceId || !service || window !== sender()) {
      monitor?.stop();
      window = sender();
      activeWorkspaceId = target.id;
      service = new CollaborationService(new CollaborationTaskStore(target.root), target.id);
      const current = service;
      monitor = new TaskMonitor(
        current,
        () => current === service && workspace()?.id === target.id && !!window && window === sender(),
        task => window?.send('collaboration:updated', task),
      );
    }
    return service;
  };

  const watch = async (promise: Promise<CollaborationTask>) => {
    const current = monitor;
    const task = await promise;
    current?.watch(task);
    return task;
  };
  const resume = async () => {
    const current = currentService();
    const tasks = await current.list();
    if (current === service) for (const task of tasks) monitor?.watch(task);
    return tasks;
  };

  ipcMain.on('startup:workbench-loaded', (event, error?: string) => {
    if (error || !process.env.AXCOR_COLLABORATION_HOME || workspace()?.kind !== 'local') return;
    if (event.sender !== sender() || event.senderFrame !== event.sender.mainFrame) return;
    // The panel retries and surfaces any local configuration or storage errors on open.
    void resume()
      .then(tasks => {
        for (const task of tasks) {
          if (needsInterface(task) && workspace()?.id === task.source.workspaceId && event.sender === sender())
            event.sender.send('collaboration:updated', task);
        }
      })
      .catch(() => {});
  });
  ipcMain.handle('collaboration:contacts', event => {
    authorize(event);
    return currentService().contacts();
  });
  ipcMain.handle('collaboration:inbox', event => {
    authorize(event);
    return currentService().inbox();
  });
  ipcMain.handle('collaboration:decide', (event, input: CompatibilityDecision) => {
    authorize(event);
    return currentService().decide(input);
  });
  ipcMain.handle('collaboration:answer', (event, taskId: string, reply: InterfaceReply) => {
    authorize(event);
    return watch(currentService().answer(taskId, reply));
  });
  ipcMain.handle('collaboration:refresh', (event, taskId: string) => {
    authorize(event);
    return watch(currentService().refresh(taskId));
  });
  ipcMain.handle('collaboration:list', (event): ReturnType<CollaborationBridge['list']> => {
    authorize(event);
    return resume();
  });
  ipcMain.handle('collaboration:get', (event, taskId: string): ReturnType<CollaborationBridge['get']> => {
    authorize(event);
    return currentService().get(taskId);
  });
  ipcMain.handle('collaboration:create', async (event, input: CollaborationDraft) => {
    authorize(event);
    return currentService().create(input);
  });
  ipcMain.handle(
    'collaboration:approve-and-send',
    (event, taskId: string, token: string): ReturnType<CollaborationBridge['approveAndSend']> => {
      authorize(event);
      return watch(currentService().approveAndSend(taskId, token));
    },
  );
  ipcMain.handle('collaboration:cancel', (event, taskId: string): ReturnType<CollaborationBridge['cancel']> => {
    authorize(event);
    return watch(currentService().cancel(taskId));
  });
  ipcMain.handle(
    'collaboration:capture-snapshot',
    (event, taskId: string): ReturnType<CollaborationBridge['captureSnapshot']> => {
      authorize(event);
      return currentService().captureSnapshot(taskId);
    },
  );
}
