/**
 * In-process plugin task queue for `createApp({ pluginTaskQueue })`. It
 * keeps each started task until the test delivers it, so a test controls
 * the time of each delivery, as the queue's delay and backoff would.
 */
import type { createApp } from "@/app";
import {
  pluginTaskId,
  type PluginTaskQueueMessage,
  type PluginTaskSendOptions,
} from "@/chat/plugins/task-queue";

type PluginTaskQueueOption = NonNullable<
  NonNullable<Parameters<typeof createApp>[0]>["pluginTaskQueue"]
>;

interface QueuedTask {
  deliveries: number;
  done: boolean;
  message: PluginTaskQueueMessage;
  options: PluginTaskSendOptions | undefined;
}

/**
 * Return a check that is true only for the first send of each queue dedupe
 * key. The key is the real sender's: the send's own key, or the task id of
 * a session task (`createVercelPluginTaskSender`).
 */
export function createPluginTaskDedupe() {
  const keys = new Set<string>();
  return (
    message: PluginTaskQueueMessage,
    options: PluginTaskSendOptions | undefined,
  ): boolean => {
    const key =
      "params" in message ? pluginTaskId(message) : options?.idempotencyKey;
    if (!key) return true;
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  };
}

/** Create the queue. Pass `pluginTaskQueue` to `createApp`. */
export function createPluginTaskQueueTestAdapter() {
  let consume: Parameters<PluginTaskQueueOption>[0] | undefined;
  const sent: QueuedTask[] = [];
  const firstSend = createPluginTaskDedupe();
  const pluginTaskQueue: PluginTaskQueueOption = (next) => {
    consume = next;
    return {
      async send(message, options) {
        if (!firstSend(message, options)) return;
        sent.push({ deliveries: 0, done: false, message, options });
      },
    };
  };
  return {
    pluginTaskQueue,
    /** The tasks that were sent, oldest first, with their send options. */
    sent: () => sent.map(({ message, options }) => ({ message, options })),
    /**
     * Deliver each task that is not done once, or only the tasks named
     * `only.name`. A task that throws stays for its next delivery. Return
     * the number of deliveries.
     */
    async deliver(only?: { name: string }): Promise<number> {
      if (!consume) throw new Error("Create the app with this queue first");
      const due = sent.filter(
        (task) => !task.done && (!only || task.message.name === only.name),
      );
      for (const task of due) {
        task.deliveries += 1;
        try {
          await consume(task.message, { deliveryCount: task.deliveries });
          task.done = true;
        } catch {
          // The queue delivers it again after its backoff.
        }
      }
      return due.length;
    },
  };
}
