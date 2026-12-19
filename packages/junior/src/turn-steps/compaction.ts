import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { BotConfig } from "@/chat/config";
import { threadMessageProvenanceSchema } from "@/threads/provenance";
import {
  CONTEXT_COMPACTION_PROMPT_NAME,
  summarizeContext,
} from "@/chat/agent/context-summary";
import { logException } from "@/chat/logging";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  ContextInputLimitExceededError,
  type ActiveContextCompactionArgs,
} from "@/chat/services/context-compaction";
import { compactionReplacementSchema } from "@/chat/services/compaction-event";
import type {
  CompactionPlan,
  CompactionWrite,
} from "@/chat/services/context-compaction-plan";
import { compactWithPreparedSummary } from "@/chat/services/context-compaction-swap";
import { compactWithTurnStartSummary } from "@/chat/services/context-compaction-turn-start";
import type { BackgroundCompactionQueue } from "@/chat/services/background-compaction-queue";
import { estimateRequestOverheadTokens } from "@/chat/services/token-estimate";
import type { ModelClient } from "@/core/model/client";
import { foldLeadingSystemMessages } from "@/core/prompt/system-messages";
import type { AdvanceTurnOptions, ModelCallRequest } from "@/core/turn/advance";
import { TurnFailedError } from "@/core/turn/failure";
import type { ClaimedTurn, TurnFailure } from "@/core/turn/state";
import {
  requestBeforeModelCall,
  type TurnBackgroundCompactionDeps,
} from "./background-compaction";
import { TURN_CONTEXT_FRAGMENT } from "./turn-context";

type CompactionDeps = {
  app: ActiveContextCompactionArgs["app"] & TurnBackgroundCompactionDeps["app"];
  client: ModelClient;
  bot: Pick<BotConfig, "contextWindowTokens">;
  registrations: readonly PluginRegistration[];
  backgroundCompactionQueue?: BackgroundCompactionQueue;
  onCompactionStart?: (turn: ClaimedTurn) => void | Promise<void>;
};

export function turnCompaction(
  deps: CompactionDeps,
): NonNullable<AdvanceTurnOptions["beforeModelCall"]> {
  return async (turn, request, signal) => {
    let plan: CompactionPlan | undefined;
    const choose: CompactionWrite = async (_app, _threadId, chosen) => {
      plan = chosen;
      return { compacted: true };
    };
    try {
      if (!isOnlyReplacement(request)) {
        const args = compactionArgs(deps, turn, request, signal);
        await compactWithPreparedSummary(
          args,
          (messages, summarySignal) =>
            summarizeContext((appended, maxTokens) =>
              sendSummaryRequest(
                deps.client,
                request,
                [...messages, ...appended],
                maxTokens,
                summarySignal ?? signal,
              ),
            ),
          choose,
        );
        if (!plan && args.mode === "blocking") {
          await compactWithTurnStartSummary(
            args,
            deps.registrations,
            turn.turnId,
            choose,
          );
        }
      }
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
    return (
      plan && {
        replacement: compactionReplacementSchema.parse(plan.replacement),
      }
    );
  };
}

function isOnlyReplacement({
  history,
  replacementSeq,
}: ModelCallRequest): boolean {
  return (
    replacementSeq !== undefined &&
    history.every((entry) => entry.seq <= replacementSeq)
  );
}

function compactionArgs(
  { app, bot, onCompactionStart }: Omit<CompactionDeps, "client">,
  turn: ClaimedTurn,
  request: ModelCallRequest,
  signal: AbortSignal,
): ActiveContextCompactionArgs {
  const inputs = request.newMessages.flatMap((message) =>
    message.source === "input"
      ? [
          {
            message: message.message,
            provenance: threadMessageProvenanceSchema.parse(message.provenance),
          },
        ]
      : [],
  );
  const startsTurn =
    inputs.length > 0 &&
    !request.history.some((entry) => entry.turnId === turn.turnId);
  const isTurnContext = (message: (typeof request.newMessages)[number]) =>
    startsTurn &&
    message.source === "fragment" &&
    message.fragment === TURN_CONTEXT_FRAGMENT;
  const turnContext = request.newMessages.flatMap((message) =>
    isTurnContext(message) ? [message.message] : [],
  );
  const fragments = request.newMessages.flatMap((message) =>
    message.source === "fragment" && !isTurnContext(message)
      ? [message.message]
      : [],
  );
  return {
    app,
    threadId: turn.threadId,
    modelId: request.model.id,
    contextWindowTokens: bot.contextWindowTokens,
    mode: startsTurn ? "blocking" : "active",
    piMessages: [
      ...request.history.map((entry) => entry.message),
      ...turnContext,
    ],
    pendingMessages: inputs,
    appendedLater: fragments,
    onCompactionStart: onCompactionStart && (() => onCompactionStart(turn)),
    requestOverheadTokens: estimateRequestOverheadTokens(
      request.baseSystemPrompt,
      request.tools,
      request.model.id,
    ),
    isTurnMessage: (_messages, index) =>
      index >= request.history.length ||
      request.history[index]?.turnId === turn.turnId,
    signal,
  };
}

async function sendSummaryRequest(
  client: ModelClient,
  request: ModelCallRequest,
  messages: PiMessage[],
  maxTokens: number,
  signal: AbortSignal,
) {
  const folded = foldLeadingSystemMessages(request.baseSystemPrompt, messages);
  const reply = await client.complete(
    {
      model: request.model,
      session: request.session,
      context: { ...folded, tools: request.tools },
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
