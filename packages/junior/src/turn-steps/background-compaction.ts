// Main's background summary request, for core Turns. Core keeps no request
// prefix, so the host saves it in the state adapter when compaction checks
// a model request. The request after a Turn's last reply reads it there.
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type { PiMessage } from "@/chat/pi/messages";
import {
  requestBackgroundCompaction,
  SNAPSHOT_TTL_MS,
  type BackgroundRequestPrefix,
} from "@/chat/services/background-compaction";
import type { BackgroundCompactionQueue } from "@/chat/services/background-compaction-queue";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { CompactionRequest } from "@/core/turn/advance";
import type { TurnEndReport } from "@/core/turn/end-report";

/** What a core Turn's background request needs from the host. */
export type TurnBackgroundCompactionDeps = {
  app: Pick<AppContext, "state" | "stores" | "gatewayProviderCopies">;
  bot: Pick<BotConfig, "contextWindowTokens">;
  queue: BackgroundCompactionQueue | undefined;
};

/** The prefix of a Turn's model request, with its model. */
type TurnRequestPrefix = BackgroundRequestPrefix & {
  conversationPrivacy: ConversationPrivacy;
  modelId: string;
};

function prefixKey(turnId: string): string {
  return `junior:turn-request-prefix:${turnId}`;
}

function requestPrefix(
  request: Pick<CompactionRequest, "baseSystemPrompt" | "model" | "tools">,
): TurnRequestPrefix {
  return {
    // The Turn records content only for a public Conversation.
    conversationPrivacy: request.model.recordContent ? "public" : "private",
    modelId: request.model.id,
    systemPrompt: request.baseSystemPrompt,
    thinkingLevel:
      request.model.reasoning === "none" ? "off" : request.model.reasoning,
    // Core's request sends no tool label or constrained sampling.
    tools: request.tools.map((tool) => ({ ...tool, label: tool.name })),
  };
}

async function requestWithPrefix(
  { app, bot, queue }: TurnBackgroundCompactionDeps,
  conversationId: string,
  history: PiMessage[],
  { conversationPrivacy, modelId, ...prefix }: TurnRequestPrefix,
): Promise<void> {
  await requestBackgroundCompaction(app, {
    conversationId,
    conversationPrivacy,
    modelId,
    contextWindowTokens: bot.contextWindowTokens,
    queue,
    history,
    prefix: () => prefix,
  });
}

/**
 * Saves the prefix of a model request of the Turn, for the request after
 * its last reply. When compaction kept the history and `request` is not the
 * Turn's first model request, requests a background summary from it.
 */
export async function requestBeforeModelCall(
  deps: TurnBackgroundCompactionDeps,
  turn: { conversationId: string; turnId: string },
  request: CompactionRequest,
  { compacted }: { compacted: boolean },
): Promise<void> {
  if (!deps.queue) {
    return;
  }
  const prefix = requestPrefix(request);
  await deps.app.state.set(
    prefixKey(turn.turnId),
    JSON.parse(JSON.stringify(prefix)),
    SNAPSHOT_TTL_MS,
  );
  // After a replacement, the usage of the last reply counts the old history.
  if (
    compacted ||
    !request.history.some((entry) => entry.turnId === turn.turnId)
  ) {
    return;
  }
  await requestWithPrefix(
    deps,
    turn.conversationId,
    request.history.map((entry) => entry.message),
    prefix,
  );
}

/**
 * Requests a background summary after the Turn's last stored reply, with
 * the prefix saved from its model request. Main requests nothing after a
 * run that a stop or a sign-in pause aborted, so a cancelled Turn gets none,
 * and neither does a reply whose tool batch never finished.
 * Without a saved prefix, the request has no snapshot, so the job records a
 * failed attempt, as main's does when its snapshot expires.
 */
export async function requestAfterTurnEnded(
  deps: TurnBackgroundCompactionDeps,
  { executor }: Pick<EngineContext, "executor">,
  { conversationId, outcome, turnId }: TurnEndReport,
): Promise<void> {
  if (!deps.queue || outcome === "cancelled") {
    return;
  }
  const messages = await loadTurnAgentHistory({ executor }, turnId);
  let at = messages.length - 1;
  while (at >= 0 && messages[at]!.role !== "assistant") {
    at -= 1;
  }
  const reply = messages[at];
  if (reply?.role !== "assistant") {
    return;
  }
  // A batch of answer tools can end the Turn after the reply's tool calls.
  const answered = new Set(
    messages
      .slice(at + 1)
      .flatMap((message) =>
        message.role === "toolResult" ? [message.toolCallId] : [],
      ),
  );
  if (
    reply.content.some(
      (block) => block.type === "toolCall" && !answered.has(block.id),
    )
  ) {
    return;
  }
  const saved = await deps.app.state.get<TurnRequestPrefix>(prefixKey(turnId));
  if (saved) {
    await requestWithPrefix(deps, conversationId, [reply], saved);
    return;
  }
  await requestBackgroundCompaction(deps.app, {
    conversationId,
    conversationPrivacy: undefined,
    // The reply names the model that its request used.
    modelId: reply.model,
    contextWindowTokens: deps.bot.contextWindowTokens,
    queue: deps.queue,
    history: [reply],
    prefix: () => undefined,
  });
}
