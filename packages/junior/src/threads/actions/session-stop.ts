import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { randomUUID } from "node:crypto";
import { mapBounded } from "@/fan-out";
import type { StateAdapter } from "chat";
import { and, asc, inArray, isNull, lt, or } from "drizzle-orm";
import type { ThreadStore } from "@/threads/store";
import { isPersonInput } from "@/threads/kind-behavior";
import type { AppendInboundMessageResult } from "@/turn-steps/inbound-message";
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
import { publishAgentUpdate } from "@/threads/actions/publish-agent-update";
import { nextDetailVersion } from "@/db/thread-detail-version";
import { setThreadStatus } from "@/threads/sql/stored-status";
import {
  isHoldingAutomatedInput,
  resumeThreadTree,
} from "@/threads/stop-state";
import { runTurnHooks } from "@/turn-steps/turn-hooks";
import { writeStoppedInputs } from "@/turn-steps/stopped-input";
import {
  findSourcedInputsById,
  type SourcedUnreadInput,
} from "@/core/turn/inbox";
import {
  type CoreStopRecord,
  deleteCoreStopRecord,
  readCoreStopRecord,
  saveCoreStopRecord,
} from "@/threads/actions/core-stop-record";
import { createEngineContext } from "@/turn-steps/engine-context";

export type StopThreadWorkResult =
  | { status: "no_work" }
  | { runId: string; status: "requested"; droppedInputs: SourcedUnreadInput[] };

export async function enqueueAutomatedInput(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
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
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadIds: readonly string[],
  options: {
    threadStore?: ThreadStore | undefined;
    nowMs?: number;
    onStopSaved?: () => void;
    returnedToUserIds?: readonly string[] | undefined;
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
  const reported = await app.sql.transaction(async () => {
    const tx = app.sql.db();
    for (const threadId of [...threadIds].sort()) {
      // oxlint-disable-next-line no-await-in-loop -- Locks go in id order.
      await withThreadEventLock(app.sql, threadId, async () => {});
    }
    const locked = await tx
      .select({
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
    return locked.flatMap((row) =>
      !row.stoppedAt || row.stoppedAt.getTime() === stoppedAt.getTime()
        ? [row.threadId]
        : [],
    );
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
  app: Pick<BaseContext, "sql" | "state">,
  threadId: string,
  options: {
    returnedToUserIds?: readonly string[] | undefined;
    sentAtOrBeforeMs?: number | undefined;
  },
): StopTurnsOptions {
  return {
    sentAtOrBeforeMs: options.sentAtOrBeforeMs,
    canMove: (input) => isPersonInput(input.source.kind),
    keepWaiting: (input) => input.source.kind === "event",
    inTransaction: async (stopped) => {
      await writeStoppedInputs(
        { executor: app.sql, state: app.state },
        threadId,
        {
          turnIds: stopped.turnIds,
          waiting: unclaimedOf(stopped),
          returnedToUserIds: options.returnedToUserIds ?? [],
        },
      );
    },
  };
}

async function finishCoreStop(
  app: Pick<BaseContext, "config" | "sql" | "state"> & CoreHooksContext,
  threadId: string,
  { returned }: StoppedTurns,
  owed: CoreStopRecord | undefined,
): Promise<StopThreadWorkResult> {
  const unclaimed = await findSourcedInputsById(
    { executor: app.sql },
    owed?.inputIds ?? [],
  );
  await runTurnHooks(app, (hooks) => hooks.inputsDropped?.(unclaimed));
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
    droppedInputs: unclaimed.filter((input) =>
      isPersonInput(input.source.kind),
    ),
  };
}
