import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { eq } from "drizzle-orm";
import { isFromStoredParent, isPersonInput } from "@/threads/kind-behavior";
import { getThreadHolds, resumeThreadTree } from "@/threads/stop-state";
import { runTurnHooks } from "@/chat/core-hooks/turn-hooks";
import { eventBatchWaitMs } from "@/turn-inputs/mailbox-turn";
import type { EngineContext } from "@/core/engine-context";
import type {
  PlacementDecision,
  PlacementRules,
  WaitingInput,
} from "@/core/turn/place";
import { juniorThreads } from "@/db/schema";
import { endsAutomatedTurnLimit } from "./automated-turn-limit";
import { writeHeldInputs } from "@/turn-inputs/held-input";
import {
  type HoldReason,
  writeHeldInputNotes,
} from "@/turn-inputs/held-input-notes";
import { inputSource } from "@/turn-records/input-source";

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
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext,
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
      });
      if (kept) {
        const host = { executor: context.executor, state: app.state };
        await writeHeldInputNotes(host, threadId, kept);
        await writeHeldInputs(host, threadId, kept);
      }
      if (resumeAtMs !== undefined) {
        await resumeThreadTree(app, threadId, resumeAtMs);
      }
      return { decisions };
    },
    async committed(_threadId, { dropped }) {
      if (dropped.length === 0) return;
      await runTurnHooks(app, (hooks) => hooks.inputsDropped?.(dropped));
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
    .select({ parentThreadId: juniorThreads.parentThreadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return row?.parentThreadId ?? undefined;
}
