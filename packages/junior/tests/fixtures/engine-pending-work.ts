// The work that the engine fixture's drain waits for, and how a drain that
// is not idle names it.
import type { InProcessWorkQueue } from "./in-process-work-queue";
import type { watchCoreQueueDelays } from "./core-queue-delays";

/**
 * Work that runs beside a request, such as a plugin task or a core queue
 * push. Each task has a label, and each failure goes to `errors`.
 */
export function createBackgroundTasks() {
  const tasks = new Set<Promise<unknown>>();
  const labels = new WeakMap<Promise<unknown>, string>();
  const errors: unknown[] = [];
  const track = (task: Promise<unknown>, label: string) => {
    const tracked = task.catch((error: unknown) => {
      errors.push(error);
    });
    tasks.add(tracked);
    labels.set(tracked, label);
    void tracked.finally(() => tasks.delete(tracked));
  };
  const runningLabels = () =>
    [...tasks].map((each) => labels.get(each) ?? "unlabeled");
  return { errors, runningLabels, tasks, track };
}

/** Name the work that a drain still waits for, for its timeout error. */
export function describePendingWork(args: {
  background: ReturnType<typeof createBackgroundTasks>;
  coreDelays: ReturnType<typeof watchCoreQueueDelays> | undefined;
  workQueue: InProcessWorkQueue;
}): string {
  const { background, coreDelays, workQueue } = args;
  const started = new Set(workQueue.started());
  const deliveries = workQueue.running();
  const runningCount = deliveries.filter((each) => started.has(each)).length;
  const coreSendInMs = (coreDelays?.dueAtMs() ?? 0) - Date.now();
  return [
    `${runningCount} running deliveries`,
    `${deliveries.length - runningCount} deliveries waiting for their delay`,
    `background tasks: ${background.runningLabels().join(", ") || "none"}`,
    ...(coreSendInMs > 0 ? [`a core queue send due in ${coreSendInMs}ms`] : []),
    ...(coreDelays?.hasRetries()
      ? ["core queue retries waiting for their lease"]
      : []),
  ].join("; ");
}
