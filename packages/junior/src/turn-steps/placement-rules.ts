// The host's placement rules for core Turns: a person's input runs before
// automated input, and Events wait out a batching window. A stop or the
// automated-Turn limit holds Events, as main's `enqueueAutomatedInput`
// does, and keeps them as Conversation notes for the next Turn. A stop also
// drops a person's input or a parent message sent by it.
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import {
  isFromStoredParent,
  isPersonInput,
} from "@/chat/conversations/kind-behavior";
import {
  getConversationHolds,
  resumeConversationTree,
} from "@/chat/conversations/stop-state";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import { eventBatchWaitMs } from "@/chat/task-execution/mailbox-turn";
import type { EngineContext } from "@/core/engine-context";
import type {
  PlacementDecision,
  PlacementRules,
  WaitingInput,
} from "@/core/turn/place";
import { juniorConversations } from "@/db/schema";
import { endsAutomatedTurnLimit } from "./automated-turn-limit";
import {
  compat__endMainWaitsForPlaced,
  compat__holdWhileMainRuns,
  type MainTurnsApp,
} from "./compat__main-exclusion";
import { compat__writeHeldInputs } from "./compat__held-input";
import { type HoldReason, writeHeldInputNotes } from "./held-input-notes";
import { inputSource } from "./input-source";

// A person's input goes before automated input that waits with it.
const PERSON_RANK = 0;
const AUTOMATED_RANK = 1;

const isEvent = (input: WaitingInput) => input.source.kind === "event";
const isPerson = (input: WaitingInput) => isPersonInput(input.source.kind);
const isParentMessage = (input: WaitingInput) =>
  input.source.kind === "parent_message";
const isWork = (input: WaitingInput) =>
  isPerson(input) || isParentMessage(input);

// Main's mailbox Turns: web, Event and parent input. A new one ends every
// other open one (`supersedeOpenMailboxTurns`), such as one that waits for a
// sign-in, and leaves a Slack Turn's wait.
const MAILBOX_SOURCES = new Set(["web", "event", "parent_message"]);

/** What the rules decide, and when an input ends the stop or the limit. */
type Decided = {
  decisions: Map<string, PlacementDecision>;
  /** Events that a stop or the limit drops and keeps as notes. */
  kept?: { inputIds: string[]; reason: HoldReason };
  /** The sent time of the latest input that ends the hold. */
  resumeAtMs?: number;
};

/**
 * Decides the waiting inputs of one Conversation, given its holds and the
 * time now. Events wait after the oldest waiting Event arrived as long as
 * main's delayed wake does for that many Events, so Events that arrive close
 * together share a Turn. An Event's sent time is when it occurred, which a
 * late webhook puts outside the window.
 */
export function decidePlacement({
  inputs: waiting,
  storedParent,
  stoppedAtMs,
  atTurnLimit = false,
  eventWaitMs,
  nowMs,
}: {
  inputs: WaitingInput[];
  /** The stored parent, read when a parent message waits. */
  storedParent?: string | undefined;
  stoppedAtMs: number | undefined;
  atTurnLimit?: boolean;
  eventWaitMs: number;
  nowMs: number;
}): Decided {
  const decisions = new Map<string, PlacementDecision>();
  const inputs = waiting.filter((input) => {
    if (
      !isParentMessage(input) ||
      isFromStoredParent(inputSource(input.source), storedParent)
    ) {
      return true;
    }
    decisions.set(input.inputId, { kind: "drop" });
    return false;
  });
  const place = (input: WaitingInput) =>
    decisions.set(input.inputId, {
      kind: "place",
      rank: isPerson(input) ? PERSON_RANK : AUTOMATED_RANK,
    });
  // A held Event starts no Turn. The next Turn sees its note.
  const keep = (reason: HoldReason): Decided["kept"] => {
    const inputIds = inputs.filter(isEvent).map((input) => input.inputId);
    for (const inputId of inputIds) {
      decisions.set(inputId, { kind: "drop" });
    }
    return { inputIds, reason };
  };
  if (stoppedAtMs !== undefined) {
    // New work ends the stop, as main's `endStopForParentMessage` and its
    // person resume do. A replayed parent message is no new input.
    const resumers = inputs.filter(
      (input) => isWork(input) && input.sentAt.getTime() > stoppedAtMs,
    );
    for (const input of inputs) {
      if (isWork(input) && !resumers.includes(input)) {
        decisions.set(input.inputId, { kind: "drop" });
      } else if (!isEvent(input)) {
        place(input);
      }
    }
    return {
      decisions,
      kept: keep("stop"),
      ...(resumers.length > 0
        ? {
            resumeAtMs: Math.max(
              ...resumers.map((input) => input.sentAt.getTime()),
            ),
          }
        : undefined),
    };
  }
  // At the limit, Events hold until a person's input or a parent message
  // ends it, as main's `resumeForPersonInput` does.
  const limitEnders = atTurnLimit ? inputs.filter(endsAutomatedTurnLimit) : [];
  if (atTurnLimit && limitEnders.length === 0) {
    for (const input of inputs) {
      if (!isEvent(input)) {
        place(input);
      }
    }
    return { decisions, kept: keep("limit") };
  }
  const events = inputs.filter(isEvent);
  const windowEndMs =
    events.length > 0
      ? Math.min(...events.map((input) => input.receivedAt.getTime())) +
        eventBatchWaitMs(events.length, eventWaitMs)
      : undefined;
  for (const input of inputs) {
    if (isEvent(input) && windowEndMs !== undefined && windowEndMs > nowMs) {
      decisions.set(input.inputId, { kind: "hold", until: windowEndMs });
    } else {
      place(input);
    }
  }
  return {
    decisions,
    ...(limitEnders.length > 0
      ? {
          resumeAtMs: Math.max(
            ...limitEnders.map((input) => input.sentAt.getTime()),
          ),
        }
      : undefined),
  };
}

/** Build the placement rules that the host gives core. */
export function createTurnPlacementRules(
  app: MainTurnsApp & Pick<AppContext, "slackAdapter">,
): PlacementRules {
  return {
    async decide(conversationId, inputs, context) {
      const { resumeAtMs, kept, decisions } = decidePlacement({
        inputs,
        storedParent: inputs.some(isParentMessage)
          ? await readStoredParent(context, conversationId)
          : undefined,
        ...(await getConversationHolds(app, conversationId)),
        eventWaitMs: app.config.bot.eventWaitMs,
        nowMs: context.nowMs,
      });
      if (kept) {
        const host = { executor: context.executor, state: app.state };
        await writeHeldInputNotes(host, conversationId, kept);
        // Compat: main's readers show each held Event as skipped.
        await compat__writeHeldInputs(host, conversationId, kept.inputIds);
      }
      if (resumeAtMs !== undefined) {
        // Core holds the Conversation lock, and the resume takes it first, so
        // the lock order matches every other writer's.
        await resumeConversationTree(app, conversationId, resumeAtMs);
      }
      return {
        decisions: await compat__holdWhileMainRuns(
          app,
          conversationId,
          decisions,
          context.nowMs,
        ),
      };
    },
    // A dropped input lost its Turn, so its receipt clears as a stop clears
    // it. A parent message from another parent has no receipt.
    async committed(conversationId, { dropped, placed }) {
      if (dropped.length > 0) await clearSlackReceipts(app, dropped);
      await compat__endMainWaitsForPlaced(app, conversationId, placed);
    },
    endsWait: (input, waiting) =>
      MAILBOX_SOURCES.has(input.source.kind) &&
      MAILBOX_SOURCES.has(waiting.source.kind),
  };
}

// Its parent can change when a person moves the Conversation, so it is read
// when a parent message takes a Turn.
async function readStoredParent(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<string | undefined> {
  const [row] = await executor
    .db()
    .select({ parentConversationId: juniorConversations.parentConversationId })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return row?.parentConversationId ?? undefined;
}
