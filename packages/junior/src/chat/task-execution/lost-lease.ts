import type { AppContext } from "@/app/context-types";
import type { Destination } from "@sentry/junior-plugin-api";
import { logException } from "@/chat/logging";
import { nudgeIdempotencyKey } from "./queue";
import {
  ensureThreadWake,
  getThreadWorkState,
  recordThreadRetry,
  releaseThreadWork,
  requestAnotherSlice,
} from "./store";
import type { ProcessThreadWorkOptions } from "./worker";

export async function requestLostLeaseRecovery(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    threadId: string;
    destination?: Destination | undefined;
    leaseToken: string;
    nowMs: number;
    options: ProcessThreadWorkOptions;
  },
): Promise<void> {
  const before = await getThreadWorkState({
    threadId: args.threadId,
    state: args.options.state,
  });
  const retry = await recordThreadRetry(app, {
    beforeWorkStops: args.options.beforeWorkStops,
    threadId: args.threadId,
    leaseToken: args.leaseToken,
    conversationStore: args.options.conversationStore,
    nowMs: args.nowMs,
    state: args.options.state,
  });
  if (retry === "lost_lease") {
    return;
  }
  if (retry === "stopped") {
    logException(
      new Error("Thread work stopped after repeated failed attempts"),
      "conversation.work.retry.exhausted",
      {
        "app.run.id": before?.execution.runId ?? "unknown",
        "app.worker.last_progress_at_ms":
          before?.execution.lastProgressAtMs ?? before?.createdAtMs ?? 0,
        "app.worker.retry_count": (before?.execution.retryCount ?? 0) + 1,
      },
    );
    return;
  }
  const sliceRequested = await requestAnotherSlice(app, {
    threadId: args.threadId,
    destination: args.destination,
    leaseToken: args.leaseToken,
    conversationStore: args.options.conversationStore,
    nowMs: args.nowMs,
    state: args.options.state,
  });
  if (!sliceRequested) {
    return;
  }
  const released = await releaseThreadWork(app, {
    threadId: args.threadId,
    leaseToken: args.leaseToken,
    conversationStore: args.options.conversationStore,
    nowMs: args.nowMs,
    state: args.options.state,
  });
  if (!released) {
    return;
  }
  await ensureThreadWake(app, {
    threadId: args.threadId,
    conversationStore: args.options.conversationStore,
    idempotencyKey: nudgeIdempotencyKey(
      "lost_lease",
      args.threadId,
      args.nowMs,
    ),
    nowMs: args.nowMs,
    queue: args.options.queue,
    replaceExistingWake: true,
    state: args.options.state,
  });
}
