// The host's placement rules for core Turns: a person's input runs before
// automated input, and Events wait out a batching window. A stopped
// Conversation drops a person's input sent by the stop, and holds Events
// until a person's later input ends it, as main's `enqueueAutomatedInput`
// does; that Turn then reads them first, as main's `withHeldInput` does.
import { isPersonSource } from "@/chat/conversations/kind-behavior";
import {
  getConversationStoppedAtMs,
  resumeConversationTree,
} from "@/chat/conversations/stop-state";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import type {
  PlacementDecision,
  PlacementRules,
  WaitingInput,
} from "@/core/turn/place";

// A person's input goes before automated input that waits with it.
const PERSON_RANK = 0;
const AUTOMATED_RANK = 1;

const isEvent = (input: WaitingInput) => input.source.kind === "event";

/** What the rules decide, and when a person's input ends the stop. */
type Decided = {
  decisions: Map<string, PlacementDecision>;
  carry: string[];
  /** The sent time of the latest input that ends the stop. */
  resumeAtMs?: number;
};

/**
 * Decides the waiting inputs of one Conversation, given its stop and the
 * time now. Events wait until `EVENT_WAIT_MS` after the oldest waiting
 * Event was sent, as main's delayed wake does, so Events sent close together
 * share a Turn.
 */
export function decidePlacement({
  inputs,
  stoppedAtMs,
  nowMs,
}: {
  inputs: WaitingInput[];
  stoppedAtMs: number | undefined;
  nowMs: number;
}): Decided {
  const decisions = new Map<string, PlacementDecision>();
  const place = (input: WaitingInput) =>
    decisions.set(input.inputId, {
      kind: "place",
      rank: isPersonSource(input.source) ? PERSON_RANK : AUTOMATED_RANK,
    });
  if (stoppedAtMs !== undefined) {
    const resumers = inputs.filter(
      (input) =>
        isPersonSource(input.source) && input.sentAt.getTime() > stoppedAtMs,
    );
    for (const input of inputs) {
      if (isPersonSource(input.source) && !resumers.includes(input)) {
        decisions.set(input.inputId, { kind: "drop" });
      } else if (isEvent(input) && resumers.length === 0) {
        decisions.set(input.inputId, { kind: "hold" });
      } else {
        place(input);
      }
    }
    if (resumers.length === 0) {
      return { decisions, carry: [] };
    }
    return {
      decisions,
      carry: inputs.filter(isEvent).map((input) => input.inputId),
      resumeAtMs: Math.max(...resumers.map((input) => input.sentAt.getTime())),
    };
  }
  const events = inputs.filter(isEvent);
  const windowEndMs =
    events.length > 0
      ? Math.min(...events.map((input) => input.sentAt.getTime())) +
        EVENT_WAIT_MS
      : undefined;
  for (const input of inputs) {
    if (isEvent(input) && windowEndMs !== undefined && windowEndMs > nowMs) {
      decisions.set(input.inputId, { kind: "hold", until: windowEndMs });
    } else {
      place(input);
    }
  }
  return { decisions, carry: [] };
}

/** The placement rules that the host gives core. */
export const turnPlacementRules: PlacementRules = {
  async decide(conversationId, inputs) {
    const { resumeAtMs, ...decided } = decidePlacement({
      inputs,
      stoppedAtMs: await getConversationStoppedAtMs(conversationId),
      nowMs: Date.now(),
    });
    if (resumeAtMs !== undefined) {
      // Core holds the Conversation lock, and the resume takes it first, so
      // the lock order matches every other writer's.
      await resumeConversationTree(conversationId, resumeAtMs);
    }
    return decided;
  },
};
