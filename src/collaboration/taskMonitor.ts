import { isActiveDelivery, type CollaborationTask } from '../shared/collaboration';
import type { CollaborationService } from './collaborationService';

// One monitor per active workspace. Timers belong to the main process, not the sidebar.
export class TaskMonitor {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private polling = 0;

  constructor(
    private readonly service: Pick<CollaborationService, 'refresh'>,
    private readonly active: () => boolean,
    private readonly notify: (task: CollaborationTask) => void,
  ) {}

  stop() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  watch(task: CollaborationTask, wait = 2000) {
    const id = task.id;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (!isActiveDelivery(task) || !this.active()) return;
    const timer = setTimeout(async () => {
      if (!this.active()) return this.stop();
      if (this.polling >= 4) return this.watch(task, wait);
      this.polling++;
      try {
        const update = await this.service.refresh(id);
        // A manual refresh, cancellation or workspace switch can supersede a poll.
        if (this.timers.get(id) !== timer || !this.active()) return;
        if (update.updatedAt !== task.updatedAt) this.notify(update);
        const interval = update.status === 'waiting_human' ? 8000 : 2000;
        this.watch(update, update.error ? Math.min(wait * 2, 60_000) : interval);
      } catch (error) {
        if (this.timers.get(id) === timer && this.active()) {
          this.timers.delete(id);
          this.notify({ ...task, error: (error as Error).message });
        }
      } finally {
        this.polling--;
      }
    }, wait);
    this.timers.set(id, timer.unref());
  }
}
