import type { ToolCall } from "@earendil-works/pi-ai";
import type { PiMessage } from "@/core/model/pi-messages";
import type { BotConfig } from "@/chat/config";
import { logException, logWarn } from "@/chat/logging";
import {
  GATED_TURN_LIMIT_WRAP_UP_MESSAGE,
  MAX_FAILED_ANSWER_CALLS_PAST_LIMIT,
  TURN_LIMIT_WRAP_UP_MESSAGE,
  TurnBudgetExceededError,
  TurnToolCallLimitExceededError,
} from "@/chat/tool-runtime/turn-limit";
import { isAnswerToolName } from "@/chat/turn-answer";
import { agentTurnCostUsd } from "@/usage";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { ToolResult } from "@/core/tool";
import { TurnFailedError } from "@/core/turn/failure";
import type { TurnFailure } from "@/core/turn/state";
import { turnUsage } from "@/turn-steps/usage";

const WRAPPED_UP = "wrapped_up";
const FAILED_ANSWER = "failed_answer";

function toolCallCount(history: PiMessage[]): number {
  return history.flatMap((message) =>
    message.role === "assistant"
      ? message.content.filter((part) => part.type === "toolCall")
      : [],
  ).length;
}

export type TurnLimits = Pick<
  BotConfig,
  "maxToolCallsPerTurn" | "maxTurnCostUsd"
>;

export type TurnLimitCheck = {
  results: Map<string, ToolResult>;
  answerCallsPastLimit: Set<string>;
};

export async function checkTurnLimits(
  ctx: Pick<EngineContext, "executor">,
  turn: { turnId: string; gated: boolean },
  calls: ToolCall[],
  limits: TurnLimits,
): Promise<TurnLimitCheck> {
  const { turnId } = turn;
  const history = await loadTurnAgentHistory(ctx, turnId);
  const toolCalls = toolCallCount(history);
  const results = history.filter((message) => message.role === "toolResult");
  const costUsd = agentTurnCostUsd(await turnUsage(ctx, turnId, history)) ?? 0;
  const overBudget = costUsd >= limits.maxTurnCostUsd;
  const overToolCalls = toolCalls > limits.maxToolCallsPerTurn;
  const attributes = {
    "app.ai.cost.total_usd": costUsd,
    "app.ai.tool_call_count": toolCalls,
  };
  const wrappedUp = results.some((result) =>
    hasTurnLimit(result.details, WRAPPED_UP),
  );
  const answerCalls = turn.gated
    ? calls.filter((call) => isAnswerToolName(call.name))
    : [];
  const otherCalls = calls.filter((call) => !answerCalls.includes(call));
  const pastLimit = wrappedUp || overBudget || overToolCalls;
  const answerCallsPastLimit = new Set(
    pastLimit ? answerCalls.map((call) => call.id) : [],
  );
  if (!pastLimit || otherCalls.length === 0) {
    return { results: new Map(), answerCallsPastLimit };
  }
  if (wrappedUp) {
    const error =
      overToolCalls && !overBudget
        ? new TurnToolCallLimitExceededError(limits.maxToolCallsPerTurn)
        : new TurnBudgetExceededError(limits.maxTurnCostUsd);
    const failure: TurnFailure = {
      failureCode: "step_failed",
      failureReason: "execution_limit",
    };
    const eventId = logException(error, "agent.turn.limit.exceeded", {
      ...attributes,
      "app.turn.id": turnId,
    });
    if (eventId) {
      failure.eventId = eventId;
    }
    throw new TurnFailedError(error.message, failure);
  }
  logWarn("agent.turn.limit.wrapped_up", attributes);
  const text = turn.gated
    ? GATED_TURN_LIMIT_WRAP_UP_MESSAGE
    : TURN_LIMIT_WRAP_UP_MESSAGE;
  return {
    results: new Map(
      otherCalls.map((call) => [
        call.id,
        {
          content: [{ type: "text", text }],
          details: { turnLimit: WRAPPED_UP },
          isError: true,
        },
      ]),
    ),
    answerCallsPastLimit,
  };
}

export async function failedAnswerPastLimit(
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
  result: ToolResult,
): Promise<ToolResult> {
  const history = await loadTurnAgentHistory(ctx, turnId);
  const failures =
    history.filter(
      (message) =>
        message.role === "toolResult" &&
        hasTurnLimit(message.details, FAILED_ANSWER),
    ).length + 1;
  return {
    ...result,
    details: { turnLimit: FAILED_ANSWER },
    endsTurn: failures >= MAX_FAILED_ANSWER_CALLS_PAST_LIMIT,
  };
}

function hasTurnLimit(details: unknown, mark: string): boolean {
  return (
    typeof details === "object" &&
    details !== null &&
    "turnLimit" in details &&
    details.turnLimit === mark
  );
}
