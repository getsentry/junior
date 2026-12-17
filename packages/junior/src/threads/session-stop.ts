import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import { mapBounded } from "@/fan-out";
import type { StateAdapter } from "chat";
import { and, asc, inArray, isNull, lt, or } from "drizzle-orm";
import type { ThreadStore } from "@/threads/store";
import { isLead, isPersonInput } from "@/threads/kind-behavior";
import { stopRequests } from "@/lead/requests";
import { syncLeadSignals } from "@/chat/providers/slack/lead-signals";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/turn-steps/inbound-message";
import { appendAndEnqueueInboundMessage } from "@/turn-steps/inbound-append";
import {
  settleStoppedTurns,
  stopTurnsInTransaction,
  type StoppedTurns,
  type StopTurnsOptions,
  type UnsettledStop,
} from "@/core/turn/schedule";
import { withThreadEventLock } from "@/thread-events/lock";
import { juniorThreads } from "@/db/schema";
import { publishAgentUpdate } from "@/threads/watch-events";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { compat__recordCoreProgress } from "@/threads/sql/compat__core-work";
import { setThreadStatus } from "@/threads/sql/stored-status";
import {
  isHoldingAutomatedInput,
  resumeThreadTree,
} from "@/threads/stop-state";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import { compat__personInputMessages } from "@/turn-steps/compat__person-input-messages";
import { compat__writeStoppedTurn } from "@/turn-steps/compat__stopped-turn";
import { findSourcedInputsById } from "@/core/turn/inbox";
import {
  type CoreStopRecord,
  deleteCoreStopRecord,
  readCoreStopRecord,
  saveCoreStopRecord,
} from "./core-stop-record";
import { createEngineContext } from "@/turn-steps/engine-context";

export type StopThreadWorkResult =
  | { status: "no_work" }
  | { runId: string; status: "requested"; pendingMessages: InboundMessage[] };

export async function enqueueAutomatedInput(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: Parameters<typeof appendAndEnqueueInboundMessage>[1],
): Promise<AppendInboundMessageResult | { status: "held" }> {
  if (args.message.source !== "event") {
    throw new Error("Automated input must be an Event");
  }
  const result = await appendAndEnqueueInboundMessage(app, args);
  return result.status === "appended" &&
    (await isHoldingAutomatedInput(app, args.message.threadId))
    ? { status: "held" }
    : result;
}

export async function stopThreadTree(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "threadTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  threadIds: readonly string[],
  options: {
    threadStore?: ThreadStore | undefined;
    nowMs?: number;
    onStopSaved?: () => void;
    sentAtOrBeforeMs?: number;
    state?: StateAdapter | undefined;
    stoppedAtMs: number;
  },
): Promise<StopThreadWorkResult[]> {
  if (threadIds.length === 0) {
    return [];
  }
  const stoppedAt = new Date(options.stoppedAtMs);
  const engine = createEngineContext(app);
  const coreStops = new Map<string, UnsettledStop>();
  const priorStoppedAt = new Map<string, number | undefined>();
  const { reported, stoppedLeads } = await app.sql.transaction(async () => {
    const tx = app.sql.db();
    for (const threadId of [...threadIds].sort()) {
      // oxlint-disable-next-line no-await-in-loop -- Locks go in id order.
      await withThreadEventLock(app.sql, threadId, async () => {});
    }
    const locked = await tx
      .select({
        kind: juniorThreads.kind,
        threadId: juniorThreads.threadId,
        stoppedAt: juniorThreads.stoppedAt,
      })
      .from(juniorThreads)
      .where(inArray(juniorThreads.threadId, [...threadIds]))
      .orderBy(asc(juniorThreads.threadId))
      .for("update");
    await tx
      .update(juniorThreads)
      .set({ stoppedAt, detailVersion: nextDetailVersion })
      .where(
        and(
          inArray(juniorThreads.threadId, [...threadIds]),
          or(
            isNull(juniorThreads.stoppedAt),
            lt(juniorThreads.stoppedAt, stoppedAt),
          ),
        ),
      );
    await setThreadStatus(tx, threadIds, { status: "stopped" });
    const stoppedLeads = await stopRequests(
      tx,
      locked.filter((row) => isLead(row.kind)).map((row) => row.threadId),
      options.sentAtOrBeforeMs,
    );
    for (const threadId of threadIds) {
      coreStops.set(
        threadId,
        // oxlint-disable-next-line no-await-in-loop -- One stop per Thread, under its held lock.
        await stopTurnsInTransaction(
          engine,
          threadId,
          coreStopOptions(app, threadId, options),
        ),
      );
    }
    for (const row of locked) {
      priorStoppedAt.set(row.threadId, row.stoppedAt?.getTime());
    }
    const reported = locked.flatMap((row) =>
      !row.stoppedAt || row.stoppedAt.getTime() === stoppedAt.getTime()
        ? [row.threadId]
        : [],
    );
    return { reported, stoppedLeads };
  });
  const state = options.state ?? app.state;
  const onStopSaved = once(options.onStopSaved);
  const owed = new Map<string, CoreStopRecord>();
  for (const [threadId, stopped] of coreStops) {
    if (stopped.turnIds.length === 0 && stopped.dropped.length === 0) continue;
    onStopSaved();
    const worked = stopped.turnIds.filter(
      (turnId) => !stopped.waitingTurnIds.includes(turnId),
    );
    if (worked.length === 0 && stopped.dropped.length === 0) continue;
    const priorMs = priorStoppedAt.get(threadId);
    owed.set(threadId, {
      stoppedAtMs: Math.max(priorMs ?? 0, stoppedAt.getTime()),
      runId: worked[0] ?? randomUUID(),
      inputIds: unclaimedOf(stopped).map((input) => input.inputId),
    });
  }
  await mapBounded(threadIds, async (threadId) => {
    const record = owed.get(threadId);
    if (record) {
      await saveCoreStopRecord(state, threadId, record);
      return;
    }
    const earlier = await readCoreStopRecord(
      state,
      threadId,
      priorStoppedAt.get(threadId),
    );
    if (earlier) owed.set(threadId, earlier);
  });
  const settled = new Map(
    await mapBounded(
      [...coreStops],
      async ([threadId, stopped]) =>
        [
          threadId,
          await settleStoppedTurns(engine, threadId, stopped),
        ] as const,
    ),
  );
  await mapBounded(stoppedLeads, (lead) => syncLeadSignals(app, lead));
  await mapBounded(reported, (threadId) =>
    publishAgentUpdate(
      app,
      threadId,
      { type: "stopped", stoppedAtMs: stoppedAt.getTime() },
      {
        nowMs: stoppedAt.getTime(),
        starter: false,
        state: options.state,
        update: async () => ({
          status: "stopped",
          text: "This conversation was stopped.",
        }),
      },
    ),
  );
  return await mapBounded(threadIds, async (threadId) => {
    const result = await finishCoreStop(
      app,
      threadId,
      settled.get(threadId)!,
      owed.get(threadId),
    );
    if (owed.has(threadId)) {
      await deleteCoreStopRecord(state, threadId);
    }
    return result;
  });
}

function unclaimedOf<T extends { attemptedAt: Date | null }>({
  dropped,
}: {
  dropped: readonly T[];
}): T[] {
  return dropped.filter((input) => input.attemptedAt === null);
}

function once(callback: (() => void) | undefined): () => void {
  let called = false;
  return () => {
    if (called) return;
    called = true;
    callback?.();
  };
}

function coreStopOptions(
  app: Pick<AppContext, "sql" | "state">,
  threadId: string,
  options: { sentAtOrBeforeMs?: number | undefined },
): StopTurnsOptions {
  return {
    sentAtOrBeforeMs: options.sentAtOrBeforeMs,
    canMove: (input) => isPersonInput(input.source.kind),
    keepWaiting: (input) => input.source.kind === "event",
    inTransaction: async (stopped) => {
      await compat__writeStoppedTurn(
        { executor: app.sql, state: app.state },
        threadId,
        stopped.turnIds,
        unclaimedOf(stopped),
      );
      if (stopped.turnIds.length > 0 || stopped.dropped.length > 0) {
        await compat__recordCoreProgress(app.sql.db(), threadId, Date.now());
      }
    },
  };
}

async function finishCoreStop(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state">,
  threadId: string,
  { returned }: StoppedTurns,
  owed: CoreStopRecord | undefined,
): Promise<StopThreadWorkResult> {
  const unclaimed = await findSourcedInputsById(
    { executor: app.sql },
    owed?.inputIds ?? [],
  );
  await clearSlackReceipts(app, unclaimed);
  if (returned.length > 0) {
    await resumeThreadTree(
      app,
      threadId,
      Math.max(...returned.map((input) => input.sentAt.getTime())),
    );
  }
  if (!owed) {
    return { status: "no_work" };
  }
  return {
    status: "requested",
    runId: owed.runId,
    pendingMessages: compat__personInputMessages(threadId, unclaimed),
  };
}
