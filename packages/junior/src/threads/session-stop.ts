import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import { mapBounded } from "@/fan-out";
import type { StateAdapter } from "chat";
import { and, asc, inArray, isNull, lt, or } from "drizzle-orm";
import { STOPPED_THREAD_SKIP_REASON } from "@/threads/held-input";
import { toStoredThreadMessage } from "@/threads/messages";
import { instructionForInputs } from "@/chat/agent/prompt";
import type { ThreadStore } from "@/threads/store";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { isLead, isPersonInput } from "@/threads/kind-behavior";
import { stopRequests } from "@/lead/requests";
import { syncLeadSignals } from "@/chat/providers/slack/lead-signals";
import {
  eventBatchMessageMeta,
  renderEventBatchInputs,
} from "@/chat/events/notification";
import { eventInboxItemInputs } from "@/inbox/prompt-input";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import {
  appendAndEnqueueInboundMessage,
  stopThreadWork,
  takePendingEventMessages,
  type AppendAndEnqueueInboundMessageResult,
  type InboundMessage,
} from "@/chat/task-execution/store";
import type { StopThreadWorkResult } from "@/chat/task-execution/state";
import { cancelSignInWait } from "@/chat/task-execution/turn-cancel";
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
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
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
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";

export async function enqueueAutomatedInput(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: Parameters<typeof appendAndEnqueueInboundMessage>[1],
): Promise<AppendAndEnqueueInboundMessageResult | { status: "held" }> {
  if (args.message.source !== "event") {
    throw new Error("Automated input must be an Event");
  }
  const turnEngine = await compat__engineFor(app, args.message.conversationId, {
    destination: args.message.destination,
  });
  if (turnEngine === "core") {
    const result = await appendAndEnqueueInboundMessage(app, {
      ...args,
      turnEngine,
    });
    return result.status === "appended" &&
      (await isHoldingAutomatedInput(app, args.message.conversationId))
      ? { status: "held" }
      : result;
  }
  let held = false;
  const result = await appendAndEnqueueInboundMessage(app, {
    ...args,
    turnEngine,
    renderText: async (inboundMessageIds, messageSenders) => {
      const text = args.renderText
        ? await args.renderText(inboundMessageIds, messageSenders)
        : args.message.input.text;
      if (
        text === undefined ||
        !(await isHoldingAutomatedInput(app, args.message.conversationId))
      ) {
        return text;
      }
      await saveHeldInput(app, args.message.conversationId, [
        { ...args.message, input: { ...args.message.input, text } },
      ]);
      held = true;
      return undefined;
    },
  });
  return held ? { status: "held" } : result;
}

export async function holdPendingInput(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  threadId: string,
  options: {
    conversationStore?: ThreadStore | undefined;
    nowMs?: number | undefined;
    state?: StateAdapter | undefined;
  } = {},
): Promise<void> {
  const pending = await takePendingEventMessages(app, {
    conversationId: threadId,
    conversationStore: options.conversationStore,
    nowMs: options.nowMs,
    state: options.state ?? app.state,
  });
  if (pending.length > 0) {
    await saveHeldInput(app, threadId, pending);
  }
}

export async function stopThreadTree(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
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
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    onStopSaved?: () => void;
    queue?: ThreadWorkQueue | undefined;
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
    // The executor's transaction nests as a savepoint inside a caller's
    // lock. A Drizzle transaction would commit the caller's.
    const tx = app.sql.db();
    for (const threadId of [...threadIds].sort()) {
      // oxlint-disable-next-line no-await-in-loop -- Locks go in id order.
      await withThreadEventLock(app.sql, threadId, async () => {});
    }
    const locked = await tx
      .select({
        kind: juniorThreads.kind,
        conversationId: juniorThreads.threadId,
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
      locked.filter((row) => isLead(row.kind)).map((row) => row.conversationId),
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
      priorStoppedAt.set(row.conversationId, row.stoppedAt?.getTime());
    }
    // A Conversation that was running reports this stop. A retry of a stop
    // that failed before its report finds its own stop time and reports it
    // again; the Event key holds the stop time, so it delivers once. A later
    // stop of a stopped Conversation reports nothing.
    const reported = locked.flatMap((row) =>
      !row.stoppedAt || row.stoppedAt.getTime() === stoppedAt.getTime()
        ? [row.conversationId]
        : [],
    );
    return { reported, stoppedLeads };
  });
  const state = options.state ?? app.state;
  const onStopSaved = once(options.onStopSaved);
  const owed = new Map<string, CoreStopRecord>();
  for (const [conversationId, stopped] of coreStops) {
    if (stopped.turnIds.length === 0 && stopped.dropped.length === 0) continue;
    onStopSaved();
    const worked = stopped.turnIds.filter(
      (turnId) => !stopped.waitingTurnIds.includes(turnId),
    );
    if (worked.length === 0 && stopped.dropped.length === 0) continue;
    const priorMs = priorStoppedAt.get(conversationId);
    owed.set(conversationId, {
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
      async ([conversationId, stopped]) =>
        [
          conversationId,
          await settleStoppedTurns(engine, conversationId, stopped),
        ] as const,
    ),
  );
  await mapBounded(stoppedLeads, (lead) => syncLeadSignals(app, lead));
  const queue = options.queue ?? createVercelThreadWorkQueue(app);
  await mapBounded(reported, (threadId) =>
    publishAgentUpdate(
      app,
      threadId,
      { type: "stopped", stoppedAtMs: stoppedAt.getTime() },
      {
        nowMs: stoppedAt.getTime(),
        queue,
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
    const stopped = settled.get(threadId)!;
    let mainSaved = false;
    try {
      await holdPendingInput(app, threadId, options);
      await cancelSignInWait(app, threadId, options.state);
      const main = await stopThreadWork(app, {
        conversationId: threadId,
        conversationStore: options.conversationStore,
        nowMs: options.nowMs,
        onStopSaved: () => {
          mainSaved = true;
        },
        sentAtOrBeforeMs: options.sentAtOrBeforeMs,
        state: options.state ?? app.state,
      });
      if (mainSaved) onStopSaved();
      const core = await finishCoreStop(
        app,
        threadId,
        stopped,
        owed.get(threadId),
      );
      if (owed.has(threadId)) {
        await deleteCoreStopRecord(state, threadId);
      }
      return bothStops(main, core);
    } catch (error) {
      if (mainSaved) onStopSaved();
      throw error;
    }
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

function bothStops(
  main: StopThreadWorkResult,
  core: StopThreadWorkResult,
): StopThreadWorkResult {
  if (main.status === "no_work") return core;
  if (core.status === "no_work") return main;
  return {
    status: "requested",
    runId: main.runId,
    pendingMessages: [...main.pendingMessages, ...core.pendingMessages],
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

export async function resumeForPersonInput(
  app: Pick<AppContext, "sql">,
  threadId: string,
  messages: readonly InboundMessage[],
): Promise<void> {
  const newWork = messages.filter(
    (message) => isPersonInput(message.source) || readParentMessage(message),
  );
  if (newWork.length === 0) {
    return;
  }
  await resumeThreadTree(
    app,
    threadId,
    Math.max(...newWork.map((message) => message.createdAtMs)),
  );
}

export async function saveHeldInput(
  app: Pick<AppContext, "plugins" | "sql" | "stores">,
  threadId: string,
  messages: readonly InboundMessage[],
): Promise<void> {
  const first = messages[0]!;
  const { text } = instructionForInputs(
    renderEventBatchInputs(messages, await eventInboxItemInputs(app, messages)),
  );
  const stored = toStoredThreadMessage({
    id: first.inboundMessageId,
    role: "user",
    text: normalizeThreadText(text),
    createdAtMs: first.createdAtMs,
    ...(first.input.authorIdentityId
      ? { authorIdentityId: first.input.authorIdentityId }
      : undefined),
    meta: {
      replied: false,
      skippedReason: STOPPED_THREAD_SKIP_REASON,
      ...eventBatchMessageMeta(messages),
    },
  });
  const { createdAtMs, ...data } = stored;
  await app.stores.events.append(threadId, [
    {
      idempotencyKey: `message:${stored.messageId}`,
      createdAtMs,
      data: { type: "message", ...data },
    },
  ]);
}
