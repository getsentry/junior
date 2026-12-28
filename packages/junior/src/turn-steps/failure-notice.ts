import { destinationSchema } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/errors";
import { getInterruptionMarker } from "@/chat/interruption-marker";
import {
  createProviderError,
  isProviderErrorKind,
  type ProviderErrorKind,
} from "@/chat/pi/provider-error";
import {
  buildProviderFailureResponse,
  buildTurnFailureResponse,
} from "@/turn-records/turn-failure-response";
import { buildTurnLimitResponse } from "@/chat/tool-runtime/turn-limit";
import { TIME_LIMIT_FAILURE_REASON } from "@/core/turn/failure";
import { findTurnPlace, findTurnSource } from "@/core/turn/inbox";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { addOutboxRows } from "@/core/turn/outbox";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { writeFailureNotice } from "@/delivery/turn-notices";
import {
  REPLY_REFUSED_FAILURE_REASON,
  turnFailureLabels,
} from "@/threads/turn-failure-labels";
import { readTurnModelId } from "@/turn-records/turn-model";
import { inputSource } from "@/turn-records/input-source";
import type { HostEngineContext } from "@/turn-records/scheduling";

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
  const threw =
    turn.failureCode === "attempts_exhausted" &&
    turn.failureReason !== TIME_LIMIT_FAILURE_REASON;
  if (!threw) {
    return true;
  }
  const source = await findTurnSource(engineCtx, turn.turnId);
  const kind = source === undefined ? undefined : inputSource(source).kind;
  return kind === "slack" || kind === "local";
}

export async function recordFailureNotice(
  app: Pick<BaseContext, "config">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  message: { threadId: string; turnId: string },
): Promise<void> {
  const bot = app.config.bot;
  const turn = await findTurn(engineCtx, message.turnId);
  if (!turn || !(await getsFailureNotice(engineCtx, turn))) {
    return;
  }
  const eventId = turn.failureEventId;
  if (!eventId) {
    return;
  }
  const failedReply = (await loadTurnStepFacts(engineCtx, turn.turnId)).find(
    (fact) => fact.kind === "failed_reply",
  );
  const { executor } = engineCtx;
  const text = failureNoticeText(
    app,
    turn,
    await readTurnModelId({ executor }, bot, turn.threadId),
    eventId,
    failedReply?.text,
  );
  const place = await findTurnPlace({ executor }, turn.turnId);
  const eventSeq = await writeFailureNotice(
    { executor, state: engineCtx.state },
    {
      botName: bot.name,
      threadId: turn.threadId,
      turnId: turn.turnId,
      text,
      createdAtMs: (turn.endedAt ?? new Date()).getTime(),
      slack:
        destinationSchema.safeParse(place?.destination).data?.platform ===
        "slack",
    },
  );
  if (place) {
    await addOutboxRows({ executor }, turn, [{ eventSeq, ...place }]);
  }
}

function failureNoticeText(
  app: Pick<BaseContext, "config">,
  turn: TurnRecord,
  modelId: string,
  eventId: string,
  failedText: string | undefined,
): string {
  const bot = app.config.bot;
  const reason = turn.failureReason;
  if (reason === "execution_limit" || reason === TIME_LIMIT_FAILURE_REASON) {
    return buildTurnLimitResponse(app, eventId);
  }
  if (reason === "action_review_unavailable") {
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
      createProviderError(new Error(kind), { kind, modelId }),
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
  const { failureCode, failureReason } = turnFailureLabels(turn);
  if (failureCode !== "model_execution_failed" || !failureReason) {
    return undefined;
  }
  switch (failureReason) {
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

function isContentPolicy(message: string | null): boolean {
  return (
    message !== null &&
    createProviderError(new Error(message)).kind === "content_policy"
  );
}
