// Main's compaction, as core's `compactHistory` hook: the same policy,
// summary request and replacement as a main Turn. Core commits the
// replacement under the step's lease, so the hook only keeps the plan.
import type { BotConfig } from "@/chat/config";
import { conversationMessageProvenanceSchema } from "@/chat/conversations/provenance";
import {
  CONTEXT_COMPACTION_PROMPT_NAME,
  summarizeContext,
} from "@/chat/agent/context-summary";
import { logException } from "@/chat/logging";
import { agentRequestContext } from "@/chat/pi/agent-history";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PiMessage } from "@/chat/pi/messages";
import {
  ContextInputLimitExceededError,
  type ActiveContextCompactionArgs,
} from "@/chat/services/context-compaction";
import type { CompactionPlan } from "@/chat/services/context-compaction-plan";
import { compactWithPreparedSummary } from "@/chat/services/context-compaction-swap";
import type { BackgroundCompactionQueue } from "@/chat/services/background-compaction-queue";
import { estimateRequestOverheadTokens } from "@/chat/services/token-estimate";
import type { ModelClient } from "@/core/model/client";
import {
  prefixSystemPrompt,
  type RequestPrefix,
} from "@/core/prompt/system-messages";
import type {
  AdvanceTurnOptions,
  CompactionRequest,
} from "@/core/turn/advance";
import { TurnFailedError } from "@/core/turn/failure";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import {
  requestBeforeModelCall,
  type TurnBackgroundCompactionDeps,
} from "./background-compaction";

type CompactionDeps = {
  app: ActiveContextCompactionArgs["app"] & TurnBackgroundCompactionDeps["app"];
  client: ModelClient;
  bot: Pick<BotConfig, "contextWindowTokens">;
  /** Unset: the Turn requests no background summary. */
  backgroundCompactionQueue?: BackgroundCompactionQueue;
};

/** Main's blocking, active and prepared-summary compaction, as core's hook. */
export function turnCompaction(
  deps: CompactionDeps,
): NonNullable<AdvanceTurnOptions["compactHistory"]> {
  return async (turn, request, signal) => {
    let plan: CompactionPlan | undefined;
    try {
      await compactWithPreparedSummary(
        compactionArgs(deps, turn, request, signal),
        (messages, summarySignal) =>
          summarizeContext((appended, maxTokens) =>
            sendSummaryRequest(
              deps.client,
              turn,
              request,
              [...messages, ...appended],
              maxTokens,
              summarySignal ?? signal,
            ),
          ),
        // Core commits the replacement itself, fenced on its lease, step and
        // History version.
        async (_app, _conversationId, chosen) => {
          plan = chosen;
          return { compacted: true };
        },
      );
    } catch (error) {
      if (error instanceof ContextInputLimitExceededError) {
        throw inputLimitFailure(turn, error);
      }
      throw error;
    }
    await requestBeforeModelCall(
      { app: deps.app, bot: deps.bot, queue: deps.backgroundCompactionQueue },
      turn,
      request,
      { compacted: plan !== undefined },
    );
    return plan?.replacement;
  };
}

function compactionArgs(
  { app, bot }: Omit<CompactionDeps, "client">,
  turn: ClaimedTurn,
  request: CompactionRequest,
  signal: AbortSignal,
): ActiveContextCompactionArgs {
  const inputs = request.newMessages.flatMap((message) =>
    message.source === "input"
      ? [
          {
            message: message.message,
            provenance: conversationMessageProvenanceSchema.parse(
              message.provenance,
            ),
          },
        ]
      : [],
  );
  // Turn context and capability sections, which the next step adds again.
  const fragments = request.newMessages.flatMap((message) =>
    message.source === "fragment" ? [message.message] : [],
  );
  const startsTurn =
    inputs.length > 0 &&
    !request.history.some((entry) => entry.turnId === turn.turnId);
  return {
    app,
    conversationId: turn.conversationId,
    modelId: request.model.id,
    contextWindowTokens: bot.contextWindowTokens,
    mode: startsTurn ? "blocking" : "active",
    piMessages: request.history.map((entry) => entry.message),
    pendingMessages: inputs,
    appendedLater: fragments,
    requestOverheadTokens: estimateRequestOverheadTokens(
      prefixSystemPrompt(request.prefix),
      sentTools(request.prefix, [
        ...request.history.map(({ message }) => message),
        ...fragments,
      ]),
      request.model.id,
    ),
    isTurnMessage: (_messages, index) =>
      request.history[index]?.turnId === turn.turnId,
    signal,
  };
}

// The prefix's tools plus each tool that a system message adds, as Pi
// sends them with native tool changes: a removed tool stays declared. The
// messages' estimate counts only the sections of a system message.
function sentTools(prefix: RequestPrefix, messages: readonly PiMessage[]) {
  return [
    ...prefix.tools,
    ...messages.flatMap((message) =>
      message.role === "system" ? (message.toolsAdded ?? []) : [],
    ),
  ];
}

// The summary request is the step's request for the history alone, plus the
// summary ask, so the provider can read its cached prefix.
async function sendSummaryRequest(
  client: ModelClient,
  turn: ClaimedTurn,
  request: CompactionRequest,
  messages: PiMessage[],
  maxTokens: number,
  signal: AbortSignal,
) {
  const reply = await client.complete(
    {
      model: request.model,
      session: turn.conversationId,
      context: agentRequestContext(
        resolveGatewayModel(request.model.id),
        request.prefix,
        messages,
      ),
      maxOutputTokens: maxTokens,
      spanAttributes: { "gen_ai.prompt.name": CONTEXT_COMPACTION_PROMPT_NAME },
    },
    signal,
  );
  signal.throwIfAborted();
  if (reply.failure) {
    throw new Error(reply.failure.message);
  }
  return reply.message;
}

// Main fails a Turn whose history does not fit as a failed model run, and
// `model_failed` maps to that label.
function inputLimitFailure(
  turn: ClaimedTurn,
  error: ContextInputLimitExceededError,
): TurnFailedError {
  const failure: TurnFailure = {
    failureCode: "model_failed",
    failureReason: "unknown",
  };
  const eventId = logException(error, "context_compaction.input_limit", {
    "app.turn.id": turn.turnId,
    "app.context_tokens_estimated": error.estimatedTokens,
    "app.context_input_limit_tokens": error.inputLimitTokens,
  });
  if (eventId) {
    failure.eventId = eventId;
  }
  return new TurnFailedError(error.message, failure);
}
