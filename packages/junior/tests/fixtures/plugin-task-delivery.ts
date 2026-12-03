import { PLUGIN_TASK_MAX_DELIVERIES } from "@/chat/plugins/task-queue";

const LOCK_ERROR_PREFIX = "Could not acquire plugin task lock for ";

/**
 * Run one plugin task as the plugin task queue delivers it. A task whose
 * lock another run of it holds fails, and the queue delivers it again
 * (`src/chat/plugins/task-queue.ts`). A Turn-ended message comes at least
 * once, so a core Turn can send a task twice. Other failures stay fatal.
 */
export async function deliverPluginTask(run: () => Promise<void>) {
  for (let delivery = 1; ; delivery += 1) {
    try {
      return await run();
    } catch (error) {
      const locked =
        error instanceof Error && error.message.startsWith(LOCK_ERROR_PREFIX);
      if (!locked || delivery >= PLUGIN_TASK_MAX_DELIVERIES) throw error;
    }
    // The queue waits 30 s or more; the other run here takes milliseconds.
    await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** delivery));
  }
}
