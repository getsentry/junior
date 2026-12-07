// The notice of a failed core Turn: main's failure text with its Reference,
// sent to the Turn's Destination after its replies. Like main's, it is a
// visible message only and never enters the agent history.
import { destinationSchema } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/gate";
import { getInterruptionMarker } from "@/chat/interruption-marker";
import { logException } from "@/chat/logging";
import {
  createProviderError,
  isProviderErrorKind,
  type ProviderErrorKind,
} from "@/chat/services/provider-error";
import {
  buildProviderFailureResponse,
  buildTurnFailureResponse,
} from "@/chat/services/turn-failure-response";
import { buildTurnLimitResponse } from "@/chat/services/turn-limit";
import { TIME_LIMIT_FAILURE_REASON } from "@/core/turn/failure";
import { findTurnPlace, findTurnSource } from "@/core/turn/inbox";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { addOutboxRows } from "@/core/turn/outbox";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { compat__writeFailureNotice } from "@/delivery/compat__turn-ended";
import { REPLY_REFUSED_FAILURE_REASON } from "@/delivery/reply-failed";
import { compat__turnFailureLabels } from "./compat__turn-failure";
import { inputSource } from "./input-source";
import type { HostEngineContext } from "./engine-context";

/**
 * Whether a Turn gets a failure notice: it failed after it ran. The notice
 * also needs a Sentry event id for its Reference. A Turn that failed for a
 * refused reply has the notice of that refusal, or none, as on main.
 */
export async function getsFailureNotice(
  engineCtx: Pick<HostEngineContext, "executor">,
  turn: Pick<
    TurnRecord,
    "turnId" | "state" | "startedAt" | "failureCode" | "failureReason"
  >,
): Promise<boolean> {
  if (
    turn.state !== "failed" ||
    turn.startedAt === null ||
    turn.failureReason === REPLY_REFUSED_FAILURE_REASON
  ) {
    return false;
  }
  // A step that threw on each try. Only main's Slack runner posts a notice
  // for that (chat/providers/slack/runtime.ts
  // postFallbackErrorReplyWithLogging). Main's mailbox Turns, such as a web
  // message or an Event, end with none (chat/task-execution/
  // conversation-turn.ts:880-911).
  const threw =
    turn.failureCode === "attempts_exhausted" &&
    turn.failureReason !== TIME_LIMIT_FAILURE_REASON;
  if (!threw) {
    return true;
  }
  const source = await findTurnSource(engineCtx, turn.turnId);
  return source !== undefined && inputSource(source).kind === "slack";
}

/**
 * Writes the failure notice of a failed Turn that ran, and its outbox row
 * when the Turn has a Destination. A rerun writes neither again. Call it
 * before the Turn's replies are delivered, so the notice goes out last.
 */
export async function recordFailureNotice(
  app: Pick<AppContext, "config">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  const bot = app.config.bot;
  const turn = await findTurn(engineCtx, message.turnId);
  if (!turn || !(await getsFailureNotice(engineCtx, turn))) {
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
  const failedReply = (await loadTurnStepFacts(engineCtx, turn.turnId)).find(
    (fact) => fact.kind === "failed_reply",
  );
  const text = failureNoticeText(app, turn, eventId, failedReply?.text);
  const { executor } = engineCtx;
  await executor.transaction(async () => {
    const place = await findTurnPlace({ executor }, turn.turnId);
    const eventSeq = await compat__writeFailureNotice(
      { executor, state: engineCtx.state },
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
    await addOutboxRows({ executor }, turn, [{ eventSeq, ...place }]);
  });
}

// Main's text for each stored failure. A model failure names its provider,
// after the text of its failed reply (chat/services/turn-failure-response.ts:
// 256-276).
function failureNoticeText(
  app: Pick<AppContext, "config">,
  turn: TurnRecord,
  eventId: string,
  failedText: string | undefined,
): string {
  const bot = app.config.bot;
  const reason = turn.failureReason;
  // Main posts this note when a Turn runs out of slices, as core's time
  // limit can use up a step's tries.
  if (reason === "execution_limit" || reason === TIME_LIMIT_FAILURE_REASON) {
    return buildTurnLimitResponse(app, eventId);
  }
  if (reason === "action_review_unavailable") {
    // The review stores its provider error's kind as the end reason.
    const providerError = createProviderError(new Error(reason), {
      kind: isProviderErrorKind(turn.endReason) ? turn.endReason : "unknown",
      modelId: bot.guardianModelId,
    });
    return (
      buildProviderFailureResponse(
        app,
        new ToolActionReviewUnavailableError({ cause: providerError }),
        eventId,
      ) ?? buildTurnFailureResponse(app, eventId)
    );
  }
  const kind = providerKind(turn);
  const providerText =
    kind &&
    buildProviderFailureResponse(
      app,
      createProviderError(new Error(kind), { kind, modelId: bot.modelId }),
      eventId,
    );
  if (kind && failedText) {
    return [`${failedText}${getInterruptionMarker()}`, providerText]
      .filter(Boolean)
      .join("\n\n");
  }
  return providerText ?? buildTurnFailureResponse(app, eventId);
}

function providerKind(turn: TurnRecord): ProviderErrorKind | undefined {
  const { failureCode, failureReason } = compat__turnFailureLabels(turn);
  if (failureCode !== "model_execution_failed" || !failureReason) {
    return undefined;
  }
  switch (failureReason) {
    // A model reply with no text, no tool call and no error is an empty
    // provider response, as main reads it (turn-failure-response.ts:222).
    case "empty_output":
      return "invalid_response";
    case "suppressed_output":
    case "cut_off_output":
    case "tool_errors":
    case "execution_limit":
    case "action_review_unavailable":
      return undefined;
    default:
      return isContentPolicy(turn.endReason) ? "content_policy" : failureReason;
  }
}

// Core's kind ignores the words of the error. Main's classifier reads them
// first, so a refusal that only its text names still gets main's note.
function isContentPolicy(message: string | null): boolean {
  return (
    message !== null &&
    createProviderError(new Error(message)).kind === "content_policy"
  );
}
