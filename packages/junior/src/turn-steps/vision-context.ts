import { getAppContext } from "@/app/context";
// The image summaries of a core Turn's Slack thread. Main's Slack Turn asks
// the vision model to summarize the thread's images before it builds the
// thread context, and the block shows each one as `[image context: …]`.
// Core does the same on the step that reads the Turn's first inputs, before
// the thread-context loader reads the cache.
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import {
  hasPendingImageHydration,
  type VisionContextService,
} from "@/chat/slack/vision-context";
import {
  loadConversationVisionCache,
  persistConversationVisionCache,
} from "@/chat/slack/vision-cache";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { compat__saveVisionMessages } from "./compat__vision-messages";
import { readsFirstTurnInputs } from "./requester";

interface TurnVisionContextDeps extends Pick<EngineContext, "executor"> {
  app: AppContext;
  bot: Pick<BotConfig, "visionModelId">;
  vision: Pick<VisionContextService, "hydrateConversationVisionContext">;
}

/**
 * Summarizes the images of the Slack thread's Messages that have none yet,
 * and saves the summaries in main's vision cache and the image file ids on
 * the Messages, as main's Slack Turn does when it starts.
 */
export async function hydrateTurnVisionContext(
  { executor, app, bot, vision }: TurnVisionContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  inputs: readonly unknown[],
): Promise<void> {
  // No vision model turns vision off.
  if (!bot.visionModelId) return;
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  const { conversationId } = turn;
  const location = (await app.stores.conversations.get({ conversationId }))
    ?.location;
  if (location?.provider !== "slack" || !location.threadTs) return;

  const conversation = coerceThreadConversationState(undefined);
  conversation.vision = await loadConversationVisionCache(
    getAppContext(),
    conversationId,
  );
  await hydrateConversationMessages(getAppContext(), {
    conversation,
    conversationId,
  });
  if (
    conversation.vision.backfillCompletedAtMs &&
    !hasPendingImageHydration(conversation)
  ) {
    return;
  }
  await vision.hydrateConversationVisionContext(conversation, {
    conversationId,
    channelId: location.channelId,
    runId: turn.turnId,
    threadTs: location.threadTs,
  });
  await persistConversationVisionCache(
    getAppContext(),
    conversationId,
    conversation.vision,
  );
  await compat__saveVisionMessages(app, conversationId, conversation);
}
