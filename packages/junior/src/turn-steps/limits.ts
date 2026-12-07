// Main's per-Turn limits on a core Turn: tool calls, scripts' calls
// included, and model spend. The first tool batch past a limit gets main's
// wrap-up result, and a later batch fails the Turn. A gated Turn's answer
// calls still run, and its second failed one ends it. Counts come from the
// Turn's history, plus the cost of its dropped replies.
import type { JsonObject, JsonValue, ToolCall } from "@earendil-works/pi-ai";
import type { PiMessage } from "@/core/model/pi-messages";
import * as z from "zod";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import type { BotConfig } from "@/chat/config";
import { logException, logWarn } from "@/chat/logging";
import {
  GATED_TURN_LIMIT_WRAP_UP_MESSAGE,
  MAX_FAILED_ANSWER_CALLS_PAST_LIMIT,
  TURN_LIMIT_WRAP_UP_MESSAGE,
  TurnBudgetExceededError,
  TurnToolCallLimitExceededError,
} from "@/chat/services/turn-limit";
import { isAnswerToolName } from "@/chat/turn-answer";
import { agentTurnCostUsd } from "@/core/usage";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { ToolResult } from "@/core/tool";
import { TurnFailedError } from "@/core/turn/failure";
import type { TurnFailure } from "@/core/turn/state";
import { turnUsage } from "@/turn-steps/usage";

// The wrap-up result carries this in its details, so a later step of the
// Turn knows that the model was told to stop.
const WRAPPED_UP = "wrapped_up";
// A failed answer call past a limit carries this, so a later step counts it.
const FAILED_ANSWER = "failed_answer";

// What a `codemode` result keeps: each call of its script, and how many of
// them main's bridge charged to the Turn. Redirects and calls that never
// started are not charged.
const scriptResultSchema = z.object({
  calls: z.array(z.object({ error: z.string().optional() })).optional(),
  turnToolCalls: z.number().int().nonnegative().optional(),
});

function scriptResult(message: PiMessage): z.output<typeof scriptResultSchema> {
  if (
    message.role !== "toolResult" ||
    message.toolName !== CODEMODE_TOOL_NAME
  ) {
    return {};
  }
  return scriptResultSchema.safeParse(message.details).data ?? {};
}

const jsonObjectSchema = z.record(z.string(), z.json());

/**
 * The details of a `codemode` result with the tool calls that its script
 * charged, also when a call stopped the script to wait for a sign-in.
 */
export function withScriptToolCalls(
  details: JsonValue | undefined,
  charged: number,
): JsonObject {
  const object = jsonObjectSchema.safeParse(details).data ?? {};
  return { ...object, turnToolCalls: charged };
}

// The tool calls of the Turn's own model replies, the latest batch's
// included: its reply is the Turn's latest. Results that the Turn wrote for
// an earlier Turn's pending calls are not its calls, so they do not count.
function toolCallCount(history: PiMessage[]): number {
  let count = 0;
  for (const message of history) {
    count +=
      message.role === "assistant"
        ? message.content.filter((part) => part.type === "toolCall").length
        : (scriptResult(message).turnToolCalls ?? 0);
  }
  return count;
}

/**
 * The tool calls of a Turn so far, its scripts' calls included, as main's
 * durable tool-call total counts them.
 */
export async function turnToolCallCount(
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<number> {
  return toolCallCount(await loadTurnAgentHistory(ctx, turnId));
}

/** The per-Turn limits from the bot config. */
export type TurnLimits = Pick<
  BotConfig,
  "maxToolCallsPerTurn" | "maxTurnCostUsd"
>;

/** What a tool batch of a Turn may do under main's limits. */
export type TurnLimitCheck = {
  /** The result of each call that must not run. */
  results: Map<string, ToolResult>;
  /** The calls of a gated Turn's answer tools that run past a limit. */
  answerCallsPastLimit: Set<string>;
};

/**
 * Checks one tool batch of a Turn against main's limits. The first time the
 * Turn is over a limit, gives the wrap-up result for each call, except a
 * gated Turn's answer calls. After that, a batch with any other call throws
 * `TurnFailedError`.
 */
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
  // Dropped replies are not in the history, but the Turn paid for them too.
  const costUsd = agentTurnCostUsd(await turnUsage(ctx, turnId, history)) ?? 0;
  const overBudget = costUsd >= limits.maxTurnCostUsd;
  const overToolCalls = toolCalls > limits.maxToolCallsPerTurn;
  const attributes = {
    "app.ai.cost.total_usd": costUsd,
    "app.ai.tool_call_count": toolCalls,
  };
  // A script call past the limit got the wrap-up message, as on main.
  const wrappedUp = results.some(
    (result) =>
      hasTurnLimit(result.details, WRAPPED_UP) ||
      (scriptResult(result).calls ?? []).some(
        ({ error }) => error === TURN_LIMIT_WRAP_UP_MESSAGE,
      ),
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
    // The tool-call total only grows, so a stop under it came from spend.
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

/**
 * The result of a gated Turn's answer call that failed past a limit, marked
 * so that later steps count it. At main's cap of such failures, it ends the
 * Turn without an answer.
 */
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
