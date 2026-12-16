// The host's placement rules for core Turns: a person's input runs before
// automated input, and Events wait out a batching window. A stop or the
// automated-Turn limit holds Events, as main's `enqueueAutomatedInput`
// does, and keeps them as Conversation notes for the next Turn. A stop also
// drops a person's input or a parent message sent by it.
import { leadUpdateWaitMs } from "@/lead/updates";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isFromStoredParent, isPersonInput } from "@/threads/kind-behavior";
import { getThreadHolds, resumeThreadTree } from "@/threads/stop-state";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import { eventBatchWaitMs } from "@/chat/task-execution/mailbox-turn";
import type { EngineContext } from "@/core/engine-context";
import type {
  PlacementDecision,
  PlacementRules,
  WaitingInput,
} from "@/core/turn/place";
import { juniorThreads } from "@/db/schema";
import { endsAutomatedTurnLimit } from "./automated-turn-limit";
import {
  compat__endMainWaitsForPlaced,
  compat__holdWhileMainRuns,
  type MainTurnsApp,
} from "./compat__main-exclusion";
import { compat__writeHeldInputs } from "./compat__held-input";
import { type HoldReason, writeHeldInputNotes } from "./held-input-notes";
import { inputSource } from "./input-source";

const PERSON_RANK = 0;
const AUTOMATED_RANK = 1;

const isEvent = (input: WaitingInput) => input.source.kind === "event";
const isPerson = (input: WaitingInput) => isPersonInput(input.source.kind);
const isParentMessage = (input: WaitingInput) =>
  input.source.kind === "parent_message";
const isWork = (input: WaitingInput) =>
  isPerson(input) || isParentMessage(input);

const MAILBOX_SOURCES = new Set(["web", "event", "parent_message"]);

type Decided = {
  decisions: Map<string, PlacementDecision>;
  kept?: { inputIds: string[]; reason: HoldReason };
  resumeAtMs?: number;
};

export function decidePlacement({
  inputs: waiting,
  storedParent,
  stoppedAtMs,
  lead = false,
  openTurns = [],
  atTurnLimit = false,
  eventWaitMs,
  nowMs,
}: {
  inputs: WaitingInput[];
  storedParent?: string | undefined;
  stoppedAtMs: number | undefined;
  lead?: boolean;
  openTurns?: readonly { groupKey: string; started: boolean }[];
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
  const keep = (reason: HoldReason): Decided["kept"] => {
    const inputIds = inputs.filter(isEvent).map((input) => input.inputId);
    for (const inputId of inputIds) {
      decisions.set(inputId, { kind: "drop" });
    }
    return { inputIds, reason };
  };
  if (stoppedAtMs !== undefined) {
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
  const limitEnders = atTurnLimit ? inputs.filter(endsAutomatedTurnLimit) : [];
  if (atTurnLimit && limitEnders.length === 0) {
    for (const input of inputs) {
      if (!isEvent(input)) {
        place(input);
      }
    }
    return { decisions, kept: keep("limit") };
  }
  // Wait only to start a Turn. A child's update for the same Actor can
  // join a Lead that is reading another update now.
  const batching = (input: WaitingInput) =>
    isEvent(input) &&
    !(
      lead &&
      input.delivery === "steer" &&
      openTurns.some((turn) => turn.started && turn.groupKey === input.groupKey)
    );
  const events = inputs.filter(batching);
  const windowEndMs =
    events.length > 0
      ? Math.min(...events.map((input) => input.receivedAt.getTime())) +
        (lead
          ? leadUpdateWaitMs(eventWaitMs)
          : eventBatchWaitMs(events.length, eventWaitMs))
      : undefined;
  for (const input of inputs) {
    if (batching(input) && windowEndMs !== undefined && windowEndMs > nowMs) {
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

export function createTurnPlacementRules(
  app: MainTurnsApp & Pick<AppContext, "slackAdapter">,
): PlacementRules {
  return {
    async decide(threadId, inputs, context) {
      const { resumeAtMs, kept, decisions } = decidePlacement({
        inputs,
        storedParent: inputs.some(isParentMessage)
          ? await readStoredParent(context, threadId)
          : undefined,
        ...(await getThreadHolds(app, threadId)),
        eventWaitMs: app.config.bot.eventWaitMs,
        nowMs: context.nowMs,
        openTurns: context.openTurns,
      });
      if (kept) {
        const host = { executor: context.executor, state: app.state };
        await writeHeldInputNotes(host, threadId, kept);
        await compat__writeHeldInputs(host, threadId, kept.inputIds);
      }
      if (resumeAtMs !== undefined) {
        await resumeThreadTree(app, threadId, resumeAtMs);
      }
      return {
        decisions: await compat__holdWhileMainRuns(
          app,
          threadId,
          decisions,
          context.nowMs,
        ),
      };
    },
    async committed(threadId, { dropped, placed }) {
      if (dropped.length > 0) await clearSlackReceipts(app, dropped);
      await compat__endMainWaitsForPlaced(app, threadId, placed);
    },
    endsWait: (input, waiting) =>
      MAILBOX_SOURCES.has(input.source.kind) &&
      MAILBOX_SOURCES.has(waiting.source.kind),
  };
}

async function readStoredParent(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<string | undefined> {
  const [row] = await executor
    .db()
    .select({ parentConversationId: juniorThreads.parentThreadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return row?.parentConversationId ?? undefined;
}
