import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { hydrateThreadMessages } from "@/threads/messages";
import {
  hasPendingImageHydration,
  type VisionContextService,
} from "@/chat/slack/vision-context";
import {
  loadThreadVisionCache,
  persistThreadVisionCache,
} from "@/chat/slack/vision-cache";
import { coerceThreadState } from "@/chat/state/thread";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { compat__saveVisionMessages } from "./compat__vision-messages";
import { readsFirstTurnInputs } from "./requester";

interface TurnVisionContextDeps extends Pick<EngineContext, "executor"> {
  app: AppContext;
  bot: Pick<BotConfig, "visionModelId">;
  vision: Pick<VisionContextService, "hydrateConversationVisionContext">;
}

export async function hydrateTurnVisionContext(
  { executor, app, bot, vision }: TurnVisionContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  inputs: readonly unknown[],
): Promise<void> {
  if (!bot.visionModelId) return;
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  const { conversationId } = turn;
  const location = (await app.stores.conversations.get({ conversationId }))
    ?.location;
  if (location?.provider !== "slack" || !location.threadTs) return;

  const conversation = coerceThreadState(undefined);
  conversation.vision = await loadThreadVisionCache(app, conversationId);
  await hydrateThreadMessages(app, {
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
  await persistThreadVisionCache(app, conversationId, conversation.vision);
  await compat__saveVisionMessages(app, conversationId, conversation);
}
