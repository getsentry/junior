import type { watchCoreQueueDelays } from "./core-queue-delays";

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

export function describePendingWork(args: {
  background: ReturnType<typeof createBackgroundTasks>;
  coreDelays: ReturnType<typeof watchCoreQueueDelays> | undefined;
}): string {
  const { background, coreDelays } = args;
  const coreSendInMs = (coreDelays?.dueAtMs() ?? 0) - Date.now();
  return [
    `background tasks: ${background.runningLabels().join(", ") || "none"}`,
    ...(coreSendInMs > 0 ? [`a core queue send due in ${coreSendInMs}ms`] : []),
    ...(coreDelays?.hasRetries()
      ? ["core queue retries waiting for their lease"]
      : []),
  ].join("; ");
}
