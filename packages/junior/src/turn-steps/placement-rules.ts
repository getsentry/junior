// The host's placement rules for core Turns: a person's input runs before
// automated input, and Events wait out a batching window. A stop or the
// automated-Turn limit holds Events, as main's `enqueueAutomatedInput`
// does; a stop also drops a person's input sent by it. After the hold, the
// next Turn takes them, as main's `withHeldInput` does.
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
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import type { EngineContext } from "@/core/engine-context";
import type {
  PlacementDecision,
  PlacementRules,
  WaitingInput,
} from "@/core/turn/place";
import { juniorConversations } from "@/db/schema";
import { endsAutomatedTurnLimit } from "./automated-turn-limit";
import { compat__writeHeldInputs } from "./compat__held-input";
import { inputSource } from "./input-source";

// A person's input goes before automated input that waits with it.
const PERSON_RANK = 0;
const AUTOMATED_RANK = 1;

const isEvent = (input: WaitingInput) => input.source.kind === "event";
const isPerson = (input: WaitingInput) => isPersonInput(input.source.kind);
const isParentMessage = (input: WaitingInput) =>
  input.source.kind === "parent_message";

/** What the rules decide, and when an input ends the stop or the limit. */
type Decided = {
  decisions: Map<string, PlacementDecision>;
  carry: string[];
  /** The sent time of the latest input that ends the hold. */
  resumeAtMs?: number;
};

/**
 * Decides the waiting inputs of one Conversation, given its holds and the
 * time now. Events wait until `EVENT_WAIT_MS` after the oldest waiting
 * Event arrived, as main's delayed wake does, so Events that arrive close
 * together share a Turn. An Event's sent time is when it occurred, which a
 * late webhook puts outside the window.
 */
export function decidePlacement({
  inputs: waiting,
  storedParent,
  stoppedAtMs,
  atTurnLimit = false,
  nowMs,
}: {
  inputs: WaitingInput[];
  /** The stored parent, read when a parent message waits. */
  storedParent?: string | undefined;
  stoppedAtMs: number | undefined;
  atTurnLimit?: boolean;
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
  const hold = (input: WaitingInput) =>
    decisions.set(input.inputId, { kind: "hold" });
  if (stoppedAtMs !== undefined) {
    const resumers = inputs.filter(
      (input) => isPerson(input) && input.sentAt.getTime() > stoppedAtMs,
    );
    for (const input of inputs) {
      if (isPerson(input) && !resumers.includes(input)) {
        decisions.set(input.inputId, { kind: "drop" });
      } else if (isEvent(input)) {
        hold(input);
      } else {
        place(input);
      }
    }
    if (resumers.length === 0) {
      return { decisions, carry: [] };
    }
    // Held Events stay held if the walk does not place the person's input
    // yet, and a later pass carries them, though the stop has ended.
    return {
      decisions,
      carry: inputs.filter(isEvent).map((input) => input.inputId),
      resumeAtMs: Math.max(...resumers.map((input) => input.sentAt.getTime())),
    };
  }
  // At the limit, Events hold until a person's input or a parent message
  // ends it, as main's `resumeForPersonInput` does.
  const limitEnders = atTurnLimit ? inputs.filter(endsAutomatedTurnLimit) : [];
  if (atTurnLimit && limitEnders.length === 0) {
    for (const input of inputs) {
      if (isEvent(input)) {
        hold(input);
      } else {
        place(input);
      }
    }
    return { decisions, carry: [] };
  }
  const held = inputs.filter((input) => input.heldAt !== null);
  for (const input of held) {
    hold(input);
  }
  const events = inputs.filter(
    (input) => isEvent(input) && input.heldAt === null,
  );
  const windowEndMs =
    events.length > 0
      ? Math.min(...events.map((input) => input.receivedAt.getTime())) +
        EVENT_WAIT_MS
      : undefined;
  for (const input of inputs) {
    if (input.heldAt !== null) {
      continue;
    }
    if (isEvent(input) && windowEndMs !== undefined && windowEndMs > nowMs) {
      decisions.set(input.inputId, { kind: "hold", until: windowEndMs });
    } else {
      place(input);
    }
  }
  // Whatever ended the stop, held Events join the first input placed.
  const placesAny = [...decisions.values()].some(
    (decision) => decision.kind === "place",
  );
  return {
    decisions,
    carry: placesAny ? held.map((input) => input.inputId) : [],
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
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state">,
): PlacementRules {
  return {
    async decide(conversationId, inputs, context) {
      const { resumeAtMs, ...decided } = decidePlacement({
        inputs,
        storedParent: inputs.some(isParentMessage)
          ? await readStoredParent(context, conversationId)
          : undefined,
        ...(await getConversationHolds(app, conversationId)),
        nowMs: context.nowMs,
      });
      // Compat: main's readers show each newly held Event as skipped.
      const newlyHeld = inputs.filter((input) => {
        const decision = decided.decisions.get(input.inputId);
        return (
          input.heldAt === null &&
          decision?.kind === "hold" &&
          decision.until === undefined
        );
      });
      await compat__writeHeldInputs(
        { executor: context.executor, state: app.state },
        conversationId,
        newlyHeld.map((input) => input.inputId),
      );
      if (resumeAtMs !== undefined) {
        // Core holds the Conversation lock, and the resume takes it first, so
        // the lock order matches every other writer's.
        await resumeConversationTree(app, conversationId, resumeAtMs);
      }
      return decided;
    },
    // A dropped input lost its Turn, so its receipt clears as a stop clears
    // it. A parent message from another parent has no receipt.
    async dropped(inputs) {
      await clearSlackReceipts(app, inputs);
    },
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
