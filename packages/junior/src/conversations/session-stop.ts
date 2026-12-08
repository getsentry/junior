import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import { mapBounded } from "@/core/fan-out";
import type { StateAdapter } from "chat";
import { and, asc, inArray, isNull, lt, or } from "drizzle-orm";
import { STOPPED_CONVERSATION_SKIP_REASON } from "@/conversations/held-input";
import { toStoredConversationMessage } from "@/conversations/messages";
import { instructionForInputs } from "@/chat/agent/prompt";
import type { ConversationStore } from "@/conversations/store";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { isPersonInput } from "@/conversations/kind-behavior";
import {
  eventBatchMessageMeta,
  renderEventBatchInputs,
} from "@/chat/events/notification";
import { eventInboxItemInputs } from "@/inbox/prompt-input";
import { normalizeConversationText } from "@/chat/services/conversation-memory";
import {
  appendAndEnqueueInboundMessage,
  stopConversationWork,
  takePendingEventMessages,
  type AppendAndEnqueueInboundMessageResult,
  type InboundMessage,
} from "@/chat/task-execution/store";
import type { StopConversationWorkResult } from "@/chat/task-execution/state";
import { cancelSignInWait } from "@/chat/task-execution/turn-cancel";
import {
  settleStoppedTurns,
  stopTurnsInTransaction,
  type StoppedTurns,
  type StopTurnsOptions,
  type UnsettledStop,
} from "@/core/turn/schedule";
import { withConversationEventLock } from "@/conversation-events/lock";
import { juniorConversations } from "@/db/schema";
import { publishAgentUpdate } from "@/conversations/watch-events";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { nextDetailVersion } from "@/conversations/sql/detail-version";
import { compat__recordCoreProgress } from "@/conversations/sql/compat__core-work";
import { setConversationStatus } from "@/conversations/sql/stored-status";
import {
  isHoldingAutomatedInput,
  resumeConversationTree,
} from "@/conversations/stop-state";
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

/**
 * Accept automated input, such as a Watch Event, a message from another
 * agent, or a child result. This is the only place that holds input, while
 * `isHoldingAutomatedInput`. It checks the hold under the mailbox lock, so
 * it cannot race a stop: held input is saved as a skipped Message and never
 * reaches `pending`, and the stop holds input that was appended before it.
 */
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
    // Core's placement keeps the Event as a note for the next Turn while
    // this hold lasts (turn-steps/placement-rules.ts), so report it as held.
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
      // Save before the mailbox records the id, so a retry after a failed
      // save holds the input again.
      await saveHeldInput(app, args.message.conversationId, [
        { ...args.message, input: { ...args.message.input, text } },
      ]);
      held = true;
      return undefined;
    },
  });
  return held ? { status: "held" } : result;
}

/**
 * Hold the automated input that waits in a Conversation's mailbox. A hold
 * calls this after it is saved, so input appended before the hold is held
 * too.
 */
export async function holdPendingInput(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  conversationId: string,
  options: {
    conversationStore?: ConversationStore | undefined;
    nowMs?: number | undefined;
    state?: StateAdapter | undefined;
  } = {},
): Promise<void> {
  const pending = await takePendingEventMessages(app, {
    conversationId,
    conversationStore: options.conversationStore,
    nowMs: options.nowMs,
    state: options.state ?? app.state,
  });
  if (pending.length > 0) {
    await saveHeldInput(app, conversationId, pending);
  }
}

/**
 * Stop each Conversation of a tree until a person sends it input or its
 * parent gives it new work. Every stop path ends here: a person's stop and
 * `stopAgent`. It writes the stop in one
 * transaction with row locks, holds the automated input that already waits
 * in each mailbox, ends a Turn that waits for sign-in, and asks each running
 * Turn to stop. Each Turn it ends records one cancelled `turn_completed`.
 * Watches stay, and each Conversation that this stop starts reports
 * a `stopped` agent update to them. A Conversation that already stopped later
 * keeps that stop, so a retried or cascaded stop does not move it back.
 */
export async function stopConversationTree(
  app: Pick<
    AppContext,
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
  conversationIds: readonly string[],
  options: {
    conversationStore?: ConversationStore | undefined;
    nowMs?: number;
    /** Run once the running Turn's stop is saved. */
    onStopSaved?: () => void;
    /** Delivers each new stop to the Watches on its Conversation. */
    queue?: ConversationWorkQueue | undefined;
    /** Stop only person input sent at or before this time. */
    sentAtOrBeforeMs?: number;
    state?: StateAdapter | undefined;
    stoppedAtMs: number;
  },
): Promise<StopConversationWorkResult[]> {
  if (conversationIds.length === 0) {
    return [];
  }
  const stoppedAt = new Date(options.stoppedAtMs);
  const engine = createEngineContext(app);
  const coreStops = new Map<string, UnsettledStop>();
  const priorStoppedAt = new Map<string, number | undefined>();
  const reported = await app.sql.transaction(async () => {
    // The executor's transaction nests as a savepoint inside a caller's
    // lock. A Drizzle transaction would commit the caller's.
    const tx = app.sql.db();
    // Each Conversation's lock before its row, as placement takes them, so
    // core's cancel commits with the stop: placement never sees the stop
    // before the cancel and drops waiting person input on its own.
    for (const conversationId of [...conversationIds].sort()) {
      // oxlint-disable-next-line no-await-in-loop -- Locks go in id order.
      await withConversationEventLock(app.sql, conversationId, async () => {});
    }
    // Lock in id order, as `resumeConversationTree` does, so a stop and a
    // resume of overlapping trees cannot deadlock.
    const locked = await tx
      .select({
        conversationId: juniorConversations.conversationId,
        stoppedAt: juniorConversations.stoppedAt,
      })
      .from(juniorConversations)
      .where(inArray(juniorConversations.conversationId, [...conversationIds]))
      .orderBy(asc(juniorConversations.conversationId))
      .for("update");
    await tx
      .update(juniorConversations)
      .set({ stoppedAt, detailVersion: nextDetailVersion })
      .where(
        and(
          inArray(juniorConversations.conversationId, [...conversationIds]),
          or(
            isNull(juniorConversations.stoppedAt),
            lt(juniorConversations.stoppedAt, stoppedAt),
          ),
        ),
      );
    await setConversationStatus(tx, conversationIds, { status: "stopped" });
    for (const conversationId of conversationIds) {
      coreStops.set(
        conversationId,
        // oxlint-disable-next-line no-await-in-loop -- One stop per Conversation, under its held lock.
        await stopTurnsInTransaction(
          engine,
          conversationId,
          coreStopOptions(app, conversationId, options),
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
    return locked.flatMap((row) =>
      !row.stoppedAt || row.stoppedAt.getTime() === stoppedAt.getTime()
        ? [row.conversationId]
        : [],
    );
  });
  const state = options.state ?? app.state;
  // Core's cut is committed, so a failure from here on must not let a retry
  // apply its cutoff again. Main's saved stop counts the same way.
  const onStopSaved = once(options.onStopSaved);
  const owed = new Map<string, CoreStopRecord>();
  for (const [conversationId, stopped] of coreStops) {
    if (stopped.turnIds.length === 0 && stopped.dropped.length === 0) continue;
    onStopSaved();
    // A waiting Turn is no work to stop, as main's Turn paused for a sign-in
    // is not runnable (`chat/task-execution/state.ts:stopConversationWork`).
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
  // A retry of a stop that failed after its cut gets that cut's result.
  await mapBounded(conversationIds, async (conversationId) => {
    const record = owed.get(conversationId);
    if (record) {
      await saveCoreStopRecord(state, conversationId, record);
      return;
    }
    const earlier = await readCoreStopRecord(
      state,
      conversationId,
      priorStoppedAt.get(conversationId),
    );
    if (earlier) owed.set(conversationId, earlier);
  });
  // Its sends log their own failures, so a stop that committed returns.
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
  const queue = options.queue ?? createVercelConversationWorkQueue(app);
  await mapBounded(reported, (conversationId) =>
    publishAgentUpdate(
      app,
      conversationId,
      { type: "stopped", stoppedAtMs: stoppedAt.getTime() },
      {
        nowMs: stoppedAt.getTime(),
        queue,
        // Whoever stopped the tree knows. A person's stop of a child agent
        // tells its starter in `reportPersonStopToParent`.
        starter: false,
        state: options.state,
        update: async () => ({
          status: "stopped",
          text: "This conversation was stopped.",
        }),
      },
    ),
  );
  return await mapBounded(conversationIds, async (conversationId) => {
    const stopped = settled.get(conversationId)!;
    let mainSaved = false;
    try {
      await holdPendingInput(app, conversationId, options);
      await cancelSignInWait(app, conversationId, options.state);
      // Both engines: after a flip of the configured engine, the old one's
      // work runs on (`compat__whileCoreIdle`), and the stop must end it.
      const main = await stopConversationWork(app, {
        conversationId,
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
        conversationId,
        stopped,
        owed.get(conversationId),
      );
      if (owed.has(conversationId)) {
        await deleteCoreStopRecord(state, conversationId);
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

// One engine at a time runs a Conversation, so at most one stop finds work.
// A main Run and core input that it holds can both, so both report.
function bothStops(
  main: StopConversationWorkResult,
  core: StopConversationWorkResult,
): StopConversationWorkResult {
  if (main.status === "no_work") return core;
  if (core.status === "no_work") return main;
  return {
    status: "requested",
    runId: main.runId,
    pendingMessages: [...main.pendingMessages, ...core.pendingMessages],
  };
}

/**
 * How core's stop of a Conversation treats its inputs, by sent time when the
 * stop has a cutoff. Dropped person input that no attempt claimed comes back
 * as main's pending messages; person input after the cutoff waits and ends
 * the stop.
 */
function coreStopOptions(
  app: Pick<AppContext, "sql" | "state">,
  conversationId: string,
  options: { sentAtOrBeforeMs?: number | undefined },
): StopTurnsOptions {
  return {
    // With no cutoff, as main's stop, all waiting person input drops.
    sentAtOrBeforeMs: options.sentAtOrBeforeMs,
    // Automated input sent after the stop drops: it would run while the
    // Conversation stays stopped.
    canMove: (input) => isPersonInput(input.source.kind),
    // An Event waiting at the stop, or in a Turn that never started, is held
    // at the next placement, as main saves its pending Events as held input.
    keepWaiting: (input) => input.source.kind === "event",
    // Compat: with no Turn running, main runs a web input that waits at
    // the stop as a Turn that ends cancelled, which main's readers show.
    // A stop that finds work moves main's execution time, as main's does.
    inTransaction: async (stopped) => {
      await compat__writeStoppedTurn(
        { executor: app.sql, state: app.state },
        conversationId,
        stopped.turnIds,
        unclaimedOf(stopped),
      );
      if (stopped.turnIds.length > 0 || stopped.dropped.length > 0) {
        await compat__recordCoreProgress(
          app.sql.db(),
          conversationId,
          Date.now(),
        );
      }
    },
  };
}

/**
 * Finish core's committed stop of a Conversation. The first stopped Turn,
 * else a new id as on main, stands in for main's run.
 */
async function finishCoreStop(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state">,
  conversationId: string,
  { returned }: StoppedTurns,
  owed: CoreStopRecord | undefined,
): Promise<StopConversationWorkResult> {
  // As main's stop, clear the receipt of input that no attempt claimed: no
  // Turn reads it, so no Turn settles its receipt.
  const unclaimed = await findSourcedInputsById(
    { executor: app.sql },
    owed?.inputIds ?? [],
  );
  await clearSlackReceipts(app, unclaimed);
  // Person input sent after the cutoff ends the stop, also when the stop
  // found nothing else to cancel. If this fails, its placement ends it.
  if (returned.length > 0) {
    await resumeConversationTree(
      app,
      conversationId,
      Math.max(...returned.map((input) => input.sentAt.getTime())),
    );
  }
  if (!owed) {
    return { status: "no_work" };
  }
  return {
    status: "requested",
    runId: owed.runId,
    // A claimed input is in the transcript already, as main's drained one is.
    pendingMessages: compat__personInputMessages(conversationId, unclaimed),
  };
}

/**
 * Resume a stopped Conversation and end its automated-turn limit hold when
 * an attempt runs new work: a person's input or a parent message. Known
 * gap on main's Turn engine: input sent before the stop but received after
 * it still runs, and the Conversation stays stopped. The core Turn engine's
 * placement rules drop that input (`turn-steps/placement-rules.ts`).
 */
export async function resumeForPersonInput(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  messages: readonly InboundMessage[],
): Promise<void> {
  // At run time, not at append, so a hold set after the append still ends.
  const newWork = messages.filter(
    (message) => isPersonInput(message.source) || readParentMessage(message),
  );
  if (newWork.length === 0) {
    return;
  }
  // A Slack stop takes its time from Slack, so this compares the time each
  // message was sent, not when Junior received it.
  await resumeConversationTree(
    app,
    conversationId,
    Math.max(...newWork.map((message) => message.createdAtMs)),
  );
}

/**
 * Save held input as one skipped Message, the Message that a Turn would save
 * for it. The next Turn gets it as Turn input (`withHeldInput`). The append
 * is idempotent by Message id, and the Message takes the id of the first
 * input.
 */
export async function saveHeldInput(
  app: Pick<AppContext, "plugins" | "sql" | "stores">,
  conversationId: string,
  messages: readonly InboundMessage[],
): Promise<void> {
  const first = messages[0]!;
  const { text } = instructionForInputs(
    renderEventBatchInputs(messages, await eventInboxItemInputs(app, messages)),
  );
  const stored = toStoredConversationMessage({
    id: first.inboundMessageId,
    role: "user",
    text: normalizeConversationText(text),
    createdAtMs: first.createdAtMs,
    ...(first.input.authorIdentityId
      ? { authorIdentityId: first.input.authorIdentityId }
      : undefined),
    meta: {
      replied: false,
      skippedReason: STOPPED_CONVERSATION_SKIP_REASON,
      ...eventBatchMessageMeta(messages),
    },
  });
  const { createdAtMs, ...data } = stored;
  await app.stores.events.append(conversationId, [
    {
      idempotencyKey: `message:${stored.messageId}`,
      createdAtMs,
      data: { type: "message", ...data },
    },
  ]);
}
