// The end of each Turn, reported to the host once. `publishEndedTurns` calls
// `reportTurnsEnded` for the Turns whose Turn-ended send it recorded. The
// message can come more than once, so the report cannot come from its
// consumer.
import { count, inArray } from "drizzle-orm";
import type { AssistantMessage, Tool } from "@earendil-works/pi-ai";
import type { EngineContext } from "@/core/engine-context";
import type { ModelSettings } from "@/core/model/client";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnFailureCode } from "@/db/schema/turns";

/** A committed model reply, and what its request sent. */
export type CommittedModelReply = {
  reply: AssistantMessage;
  request: {
    /** The layout's system prompt, before the history's system message. */
    baseSystemPrompt: string;
    tools: Tool[];
    model: ModelSettings;
  };
};

/** The reply that ended one Turn. */
export type TurnLastReply = CommittedModelReply & { turnId: string };

/** How a Turn ended, as its stored state says. */
type TurnEndOutcome = "completed" | "failed" | "cancelled";

/** The facts of one Turn's end. */
export type TurnEndReport = {
  conversationId: string;
  turnId: string;
  /** The first claim. Undefined for a Turn that ended before it ran. */
  startedAtMs: number | undefined;
  endedAtMs: number;
  outcome: TurnEndOutcome;
  failureCode: TurnFailureCode | undefined;
  failureReason: string | undefined;
  /** The inputs that the Turn took. */
  inputCount: number;
  /**
   * The reply that ended the Turn, when a model step's commit ended it and
   * the same process recorded the Turn-ended send.
   */
  lastReply?: CommittedModelReply;
};

/** Receives the end of each Turn once, after the commit that ended it. */
export type ReportTurnEnded = (report: TurnEndReport) => Promise<void>;

/**
 * Reports the end of each of `turnIds` to the host. Call it once, right
 * after the commit that records their Turn-ended send. A crash between that
 * commit and the report loses the report. `lastReply` goes on the report of
 * its Turn, if that Turn is one of `turnIds`.
 */
export async function reportTurnsEnded(
  {
    executor,
    reportTurnEnded,
  }: Pick<EngineContext, "executor" | "reportTurnEnded">,
  turnIds: readonly string[],
  lastReply?: TurnLastReply,
): Promise<void> {
  if (!reportTurnEnded || turnIds.length === 0) {
    return;
  }
  const [turns, inputs] = await Promise.all([
    executor
      .db()
      .select({
        conversationId: juniorTurns.conversationId,
        turnId: juniorTurns.id,
        state: juniorTurns.state,
        startedAt: juniorTurns.startedAt,
        endedAt: juniorTurns.endedAt,
        failureCode: juniorTurns.failureCode,
        failureReason: juniorTurns.failureReason,
      })
      .from(juniorTurns)
      .where(inArray(juniorTurns.id, [...turnIds])),
    executor
      .db()
      .select({ turnId: juniorTurnInbox.turnId, inputs: count() })
      .from(juniorTurnInbox)
      .where(inArray(juniorTurnInbox.turnId, [...turnIds]))
      .groupBy(juniorTurnInbox.turnId),
  ]);
  for (const turn of turns) {
    const outcome = endOutcome(turn.state);
    if (!outcome || !turn.endedAt) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- One commit ends few Turns.
    await reportTurnEnded({
      conversationId: turn.conversationId,
      turnId: turn.turnId,
      startedAtMs: turn.startedAt?.getTime(),
      endedAtMs: turn.endedAt.getTime(),
      outcome,
      failureCode: turn.failureCode ?? undefined,
      failureReason: turn.failureReason ?? undefined,
      inputCount: inputs.find((row) => row.turnId === turn.turnId)?.inputs ?? 0,
      ...(lastReply?.turnId === turn.turnId
        ? { lastReply: { reply: lastReply.reply, request: lastReply.request } }
        : undefined),
    });
  }
}

function endOutcome(state: string): TurnEndOutcome | undefined {
  return state === "completed" || state === "failed" || state === "cancelled"
    ? state
    : undefined;
}
