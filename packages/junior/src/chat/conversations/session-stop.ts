import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import { mapBounded } from "@/chat/fan-out";
import type { StateAdapter } from "chat";
import { and, asc, inArray, isNull, lt, or } from "drizzle-orm";
import { STOPPED_CONVERSATION_SKIP_REASON } from "@/chat/conversations/held-input";
import { addConversationNote } from "@/chat/conversations/notes";
import { toStoredConversationMessage } from "@/chat/conversations/messages";
import { instructionForInputs } from "@/chat/agent/prompt";
import type { ConversationStore } from "@/chat/conversations/store";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { isPersonInput } from "@/chat/conversations/kind-behavior";
import {
  eventBatchMessageMeta,
  heldInputNoteText,
  renderEventBatchInputs,
} from "@/chat/events/notification";
import { eventInboxItemInputs } from "@/chat/inbox-items/prompt-input";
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
import { stopTurns } from "@/core/turn/schedule";
import { juniorConversations } from "@/db/schema";
import { publishAgentUpdate } from "@/chat/conversations/watch-events";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import {
  isHoldingAutomatedInput,
  resumeConversationTree,
} from "@/chat/conversations/stop-state";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import { compat__stoppedMessages } from "@/turn-steps/compat__stopped-input";
import { createEngineContext } from "@/turn-steps/engine-context";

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
  let held = false;
  const result = await appendAndEnqueueInboundMessage(app, {
    ...args,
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
  const reported = await app.sql.transaction(async () => {
    // The executor's transaction nests as a savepoint inside a caller's
    // lock. A Drizzle transaction would commit the caller's.
    const tx = app.sql.db();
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
    await holdPendingInput(app, conversationId, options);
    await cancelSignInWait(app, conversationId, options.state);
    if (app.config.turnEngine === "core") {
      return await stopCoreTurns(app, conversationId, options);
    }
    return await stopConversationWork(app, {
      conversationId,
      conversationStore: options.conversationStore,
      nowMs: options.nowMs,
      onStopSaved: options.onStopSaved,
      sentAtOrBeforeMs: options.sentAtOrBeforeMs,
      state: options.state ?? app.state,
    });
  });
}

/**
 * Cancel the open core Turns and waiting inputs of a Conversation by sent
 * time. Dropped person input that no attempt claimed comes back as main's
 * pending messages; later person input waits and ends the stop. The first
 * stopped Turn, else a new id as on main, stands in for main's run.
 */
async function stopCoreTurns(
  app: Pick<
    AppContext,
    "config" | "queue" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  options: {
    onStopSaved?: (() => void) | undefined;
    sentAtOrBeforeMs?: number | undefined;
    stoppedAtMs: number;
  },
): Promise<StopConversationWorkResult> {
  const { turnIds, dropped, returned } = await stopTurns(
    createEngineContext(app),
    conversationId,
    {
      // The stop is saved before this runs, so person input sent after it
      // can be admitted in between. It keeps running.
      sentAtOrBeforeMs: options.sentAtOrBeforeMs ?? options.stoppedAtMs,
      // Automated input sent after the stop drops: it would run while the
      // Conversation stays stopped.
      canMove: (input) => isPersonInput(input.source.kind),
      // An Event waiting at the stop is held at the next placement, as main
      // saves it as held input.
      keepWaiting: (input) => input.source.kind === "event",
    },
  );
  // As main's stop, clear the receipt of input that no attempt claimed: no
  // Turn reads it, so no Turn settles its receipt.
  const unclaimed = dropped.filter((input) => input.attemptedAt === null);
  await clearSlackReceipts(app, unclaimed);
  const stoppedWork = turnIds.length > 0 || dropped.length > 0;
  // The stop is committed, so a failed resume must not let a retry apply
  // its cutoff again.
  if (stoppedWork) {
    options.onStopSaved?.();
  }
  // Person input sent after the cutoff ends the stop, also when the stop
  // found nothing else to cancel.
  if (returned.length > 0) {
    await resumeConversationTree(
      app,
      conversationId,
      Math.max(...returned.map((input) => input.sentAt.getTime())),
    );
  }
  if (!stoppedWork) {
    return { status: "no_work" };
  }
  return {
    status: "requested",
    runId: turnIds[0] ?? randomUUID(),
    // A claimed input is in the transcript already, as main's drained one is.
    pendingMessages: compat__stoppedMessages(conversationId, unclaimed),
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
 * for it, and tell the next Turn with one Conversation note per input, the
 * way it learns of a Quiet Event. The appends are idempotent, and the
 * Message takes the id of the first input.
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
  const idempotencyKey = `message:${stored.messageId}`;
  await app.stores.events.append(conversationId, [
    { idempotencyKey, createdAtMs, data: { type: "message", ...data } },
  ]);
  // A retry finds the Message that an earlier attempt saved.
  const saved = await app.stores.events.loadByIdempotencyKey(
    conversationId,
    idempotencyKey,
  );
  for (const message of messages) {
    // oxlint-disable-next-line no-await-in-loop -- Keep the held order.
    await addConversationNote(app, {
      conversationId,
      createdAtMs: message.createdAtMs,
      key: `held_input:${message.inboundMessageId}`,
      text: heldInputNoteText(message, saved!.seq),
    });
  }
}
