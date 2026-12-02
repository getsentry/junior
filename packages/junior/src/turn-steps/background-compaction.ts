// Main's background summary request, for core Turns. Main requests after
// each model call. A core Turn requests after the reply that ends it, from
// the Turn-end report, and at its next step when compaction declines, which
// is after the tool results of the reply before it.
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { requestBackgroundCompaction } from "@/chat/services/background-compaction";
import type { BackgroundCompactionQueue } from "@/chat/services/background-compaction-queue";
import type { PiMessage } from "@/chat/pi/messages";
import type { CommittedModelReply } from "@/core/turn/end-report";

/** What a core Turn's background request needs from the host. */
export type TurnBackgroundCompactionDeps = {
  app: Pick<AppContext, "state" | "stores" | "gatewayProviderCopies">;
  bot: Pick<BotConfig, "contextWindowTokens">;
  queue: BackgroundCompactionQueue | undefined;
};

/**
 * Requests a background summary when the last reply in `messages` reported
 * an input at or above the mark. `request` is what a model request of the
 * Turn sends, which the job repeats as its prefix.
 */
export async function requestTurnBackgroundCompaction(
  { app, bot, queue }: TurnBackgroundCompactionDeps,
  conversationId: string,
  messages: PiMessage[],
  request: CommittedModelReply["request"],
): Promise<void> {
  await requestBackgroundCompaction(app, {
    conversationId,
    // The Turn records content only for a public Conversation.
    conversationPrivacy: request.model.recordContent ? "public" : "private",
    modelId: request.model.id,
    contextWindowTokens: bot.contextWindowTokens,
    queue,
    history: messages,
    prefix: () => ({
      systemPrompt: request.baseSystemPrompt,
      thinkingLevel:
        request.model.reasoning === "none" ? "off" : request.model.reasoning,
      // Core's request sends no tool label or constrained sampling.
      tools: request.tools.map((tool) => ({ ...tool, label: tool.name })),
    }),
  });
}

/**
 * Requests a background summary after the reply that ended a Turn. A reply
 * with tool calls ended a superseded Turn, and main requests nothing for an
 * aborted run.
 */
export async function requestAfterLastReply(
  deps: TurnBackgroundCompactionDeps,
  conversationId: string,
  lastReply: CommittedModelReply | undefined,
): Promise<void> {
  if (
    !lastReply ||
    lastReply.reply.content.some((block) => block.type === "toolCall")
  ) {
    return;
  }
  await requestTurnBackgroundCompaction(
    deps,
    conversationId,
    [lastReply.reply],
    lastReply.request,
  );
}
