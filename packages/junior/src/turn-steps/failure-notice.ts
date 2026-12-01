// The notice of a failed core Turn: main's failure text with its Reference,
// sent to the Turn's Destination after its replies. Like main's, it is a
// visible message only and never enters the agent history.
import { randomUUID } from "node:crypto";
import { destinationSchema } from "@sentry/junior-plugin-api";
import type { BotConfig } from "@/chat/config";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/gate";
import { logException } from "@/chat/logging";
import {
  createProviderError,
  type ProviderErrorKind,
} from "@/chat/services/provider-error";
import {
  buildProviderFailureResponse,
  buildTurnFailureResponse,
} from "@/chat/services/turn-failure-response";
import { buildTurnLimitResponse } from "@/chat/services/turn-limit";
import type { EngineContext } from "@/core/engine-context";
import { findTurnPlace } from "@/core/turn/inbox";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { juniorTurnOutbox } from "@/db/schema";
import { compat__writeFailureNotice } from "@/delivery/compat__turn-ended";

/** The bot config that authors the notice and names its models. */
export type FailureNoticeBot = Pick<
  BotConfig,
  "userName" | "modelId" | "guardianModelId"
>;

/**
 * Writes the failure notice of a failed Turn that ran, and its outbox row
 * when the Turn has a Destination. A rerun writes neither again. Call it
 * before the Turn's replies are delivered, so the notice goes out last.
 */
export async function recordFailureNotice(
  engineCtx: Pick<EngineContext, "executor">,
  message: { conversationId: string; turnId: string },
  bot: FailureNoticeBot,
): Promise<void> {
  const turn = await findTurn(engineCtx, message.turnId);
  if (turn?.state !== "failed" || !turn.startedAt) {
    return;
  }
  const eventId =
    turn.failureEventId ??
    logException(
      new Error(`Core Turn failed with ${turn.failureCode ?? "no code"}`),
      "agent.turn.execution.failed",
      { "gen_ai.conversation.id": turn.conversationId },
    );
  if (!eventId) {
    return;
  }
  const text = failureNoticeText(turn, eventId, bot);
  const { executor } = engineCtx;
  await executor.transaction(async () => {
    const place = await findTurnPlace({ executor }, turn.turnId);
    const eventSeq = await compat__writeFailureNotice(
      { executor },
      {
        botName: bot.userName,
        conversationId: turn.conversationId,
        turnId: turn.turnId,
        text,
        createdAtMs: (turn.endedAt ?? new Date()).getTime(),
        slack:
          destinationSchema.safeParse(place?.destination).data?.platform ===
          "slack",
      },
    );
    if (!place) {
      return;
    }
    await executor
      .db()
      .insert(juniorTurnOutbox)
      .values({
        id: randomUUID(),
        conversationId: turn.conversationId,
        turnId: turn.turnId,
        eventSeq,
        destination: place.destination,
        destinationKey: place.destinationKey,
        state: "pending",
      })
      // Untargeted, as `recordReplies`.
      .onConflictDoNothing();
  });
}

// Main's text for each stored failure. A model failure names its provider.
function failureNoticeText(
  turn: TurnRecord,
  eventId: string,
  bot: FailureNoticeBot,
): string {
  const reason = turn.failureReason;
  if (reason === "execution_limit") {
    return buildTurnLimitResponse(eventId);
  }
  if (reason === "action_review_unavailable") {
    // The stored reason keeps no provider kind, so the wording is generic.
    const providerError = createProviderError(new Error(reason), {
      kind: "unknown",
      modelId: bot.guardianModelId,
    });
    return (
      buildProviderFailureResponse(
        new ToolActionReviewUnavailableError({ cause: providerError }),
        eventId,
      ) ?? buildTurnFailureResponse(eventId)
    );
  }
  const kind = providerKind(turn);
  return (
    (kind &&
      buildProviderFailureResponse(
        createProviderError(new Error(kind), { kind, modelId: bot.modelId }),
        eventId,
      )) ??
    buildTurnFailureResponse(eventId)
  );
}

function providerKind(turn: TurnRecord): ProviderErrorKind | undefined {
  if (turn.failureCode !== "model_execution_failed" || !turn.failureReason) {
    return undefined;
  }
  switch (turn.failureReason) {
    case "empty_output":
    case "suppressed_output":
    case "cut_off_output":
    case "tool_errors":
    case "execution_limit":
    case "action_review_unavailable":
      return undefined;
    default:
      return turn.failureReason;
  }
}
