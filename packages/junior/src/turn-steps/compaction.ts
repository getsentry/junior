// Main's compaction, as core's `beforeModelCall` hook: the same policy,
// summary request and replacement as a main Turn. Core commits the
// replacement under the step's lease, so the hook only keeps the plan.
import type { BotConfig } from "@/chat/config";
import { conversationMessageProvenanceSchema } from "@/conversations/provenance";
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
import {
  compactionReplacementSchema,
  type CompactionReplacement,
} from "@/chat/services/compaction-event";
import type { CompactionPlan } from "@/chat/services/context-compaction-plan";
import { compactWithPreparedSummary } from "@/chat/services/context-compaction-swap";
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
  /** Unset: the Turn requests no background summary. */
  backgroundCompactionQueue?: BackgroundCompactionQueue;
  /** Runs before the summary request, as main shows its status then. */
  onCompactionStart?: (turn: ClaimedTurn) => void | Promise<void>;
};

/** Main's blocking, active and prepared-summary compaction, as core's hook. */
export function turnCompaction(
  deps: CompactionDeps,
): NonNullable<AdvanceTurnOptions["beforeModelCall"]> {
  return async (turn, request, signal) => {
    let plan: CompactionPlan | undefined;
    try {
      // A History that is only a replacement is as short as compaction
      // makes it, so compacting it again would not end.
      if (!isOnlyReplacement(request)) {
        await compactWithPreparedSummary(
          compactionArgs(deps, turn, request, signal),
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
          // Core commits the replacement itself, fenced on its lease, step and
          // History version.
          async (_app, _conversationId, chosen) => {
            plan = chosen;
            return { compacted: true };
          },
        );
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
    return plan && checkedReplacement(plan);
  };
}

/**
 * The hook's result for a compaction plan. Core stores the fields that it
 * does not read as given, so the host checks its row before core writes it.
 */
export function checkedReplacement(plan: Pick<CompactionPlan, "replacement">): {
  replacement: CompactionReplacement;
} {
  return { replacement: compactionReplacementSchema.parse(plan.replacement) };
}

// The History holds nothing after the replacement that starts its version:
// each entry is the replacement's, with its source seq or its own seq.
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
            provenance: conversationMessageProvenanceSchema.parse(
              message.provenance,
            ),
          },
        ]
      : [],
  );
  const startsTurn =
    inputs.length > 0 &&
    !request.history.some((entry) => entry.turnId === turn.turnId);
  // As main's history at a Turn's start, the history holds the new Turn
  // context: the summary request sends it, and the replacement keeps it in
  // its context message. Other fragments, such as capability sections, the
  // next step adds again.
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
    conversationId: turn.conversationId,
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

// The summary request is the step's request for the history alone, plus the
// summary ask, so the provider can read its cached prefix.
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
