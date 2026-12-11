import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { logException, logWarn, withLogContext } from "@/chat/logging";
import type { ThreadWorkQueue } from "./queue";
import {
  clearExpiredThreadLease,
  THREAD_WORK_STALE_ENQUEUE_MS,
  ensureThreadWake,
  getThreadWorkState,
  hasRunnableThreadWork,
  isInvalidThreadRecordError,
  listActiveThreadIds,
  pruneActiveThread,
  type BeforeWorkStops,
  type ThreadWorkState,
} from "./store";

const DEFAULT_RECOVERY_LIMIT = 25;

export interface ThreadWorkRecoveryResult {
  expiredLeaseCount: number;
  pendingCount: number;
}

function heartbeatIdempotencyKey(
  reason: string,
  conversationId: string,
  nowMs: number,
): string {
  return `heartbeat:${reason}:${conversationId}:${nowMs}`;
}

/** Requeue expired leases and stranded mailbox work without running the agent. */
export async function recoverThreadWork(
  app: Pick<AppContext, "config" | "plugins" | "stores"> & {
    state: StateAdapter;
  },
  args: {
    /** Ends what a conversation owns when its last attempt loses its worker. */
    beforeWorkStops?: BeforeWorkStops;
    limit?: number;
    nowMs: number;
    queue: ThreadWorkQueue;
  },
): Promise<ThreadWorkRecoveryResult> {
  if (!app.config.conversationWorkEnabled) {
    logWarn("conversation.work.recovery.disabled");
    return { expiredLeaseCount: 0, pendingCount: 0 };
  }
  const result: ThreadWorkRecoveryResult = {
    expiredLeaseCount: 0,
    pendingCount: 0,
  };
  const staleBeforeMs = args.nowMs - THREAD_WORK_STALE_ENQUEUE_MS;
  const ids = await listActiveThreadIds({
    limit: args.limit ?? DEFAULT_RECOVERY_LIMIT,
    staleBeforeMs,
    state: app.state,
  });

  for (const conversationId of ids) {
    // oxlint-disable-next-line no-await-in-loop -- Recovery writes shared work indexes, so one Conversation at a time keeps lock waits short.
    await withLogContext({ conversationId, turnEngine: "main" }, async () => {
      let work: ThreadWorkState | undefined;
      try {
        work = await getThreadWorkState({
          conversationId,
          state: app.state,
        });
      } catch (error) {
        logException(error, "conversation.work.recovery.failed");
        // An invalid record can never become runnable again. Prune it like a
        // missing one, so it cannot starve the bounded oldest-first scan.
        if (!isInvalidThreadRecordError(error)) {
          return;
        }
      }
      try {
        if (!work || !hasRunnableThreadWork(work)) {
          await pruneActiveThread(app, {
            conversationId,
            state: app.state,
          });
          return;
        }

        if (
          work.execution.lease &&
          work.execution.lease.expiresAtMs <= args.nowMs
        ) {
          const recovery = await clearExpiredThreadLease(app, {
            beforeWorkStops: args.beforeWorkStops,
            conversationId,
            nowMs: args.nowMs,
            state: app.state,
          });
          if (recovery === "not_expired") {
            return;
          }
          if (recovery === "stopped") {
            logException(
              new Error(
                "Conversation work stopped after repeated failed attempts",
              ),
              "conversation.work.retry.exhausted",
              {
                "app.run.id": work.execution.runId ?? "unknown",
                "app.worker.last_progress_at_ms":
                  work.execution.lastProgressAtMs ?? work.createdAtMs,
                "app.worker.retry_count": (work.execution.retryCount ?? 0) + 1,
              },
            );
            return;
          }
          const wake = await ensureThreadWake(app, {
            conversationId,
            idempotencyKey: heartbeatIdempotencyKey(
              "lease",
              conversationId,
              args.nowMs,
            ),
            nowMs: args.nowMs,
            queue: args.queue,
            replaceExistingWake: true,
            state: app.state,
          });
          if (wake.status === "enqueued") {
            result.expiredLeaseCount += 1;
            logWarn("conversation.work.lease_expired.requeued");
          }
          return;
        }

        if (work.execution.lease) {
          return;
        }

        const wake = await ensureThreadWake(app, {
          conversationId,
          idempotencyKey: heartbeatIdempotencyKey(
            "pending",
            conversationId,
            args.nowMs,
          ),
          nowMs: args.nowMs,
          queue: args.queue,
          state: app.state,
        });
        if (wake.status === "enqueued") {
          result.pendingCount += 1;
          logWarn("conversation.work.pending.requeued");
        }
      } catch (error) {
        logException(error, "conversation.work.recovery.failed");
      }
    });
  }

  return result;
}
