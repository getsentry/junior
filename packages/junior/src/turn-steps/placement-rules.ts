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
  atTurnLimit = false,
  eventWaitMs,
  nowMs,
}: {
  inputs: WaitingInput[];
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
        ...(await getThreadHolds(app, conversationId)),
        eventWaitMs: app.config.bot.eventWaitMs,
        nowMs: context.nowMs,
      });
      if (kept) {
        const host = { executor: context.executor, state: app.state };
        await writeHeldInputNotes(host, conversationId, kept);
        await compat__writeHeldInputs(host, conversationId, kept.inputIds);
      }
      if (resumeAtMs !== undefined) {
        await resumeThreadTree(app, conversationId, resumeAtMs);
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
    async committed(conversationId, { dropped, placed }) {
      if (dropped.length > 0) await clearSlackReceipts(app, dropped);
      await compat__endMainWaitsForPlaced(app, conversationId, placed);
    },
    endsWait: (input, waiting) =>
      MAILBOX_SOURCES.has(input.source.kind) &&
      MAILBOX_SOURCES.has(waiting.source.kind),
  };
}

async function readStoredParent(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<string | undefined> {
  const [row] = await executor
    .db()
    .select({ parentConversationId: juniorThreads.parentConversationId })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  return row?.parentConversationId ?? undefined;
}
