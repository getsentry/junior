import type { AppContext } from "@/app/context-types";
import { addReactionToMessage } from "@/chat/slack/outbound";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import type { ReactionRenderer } from "@/chat/tool-support/reactions";
import { isThreadDeliveryPaused } from "@/threads/delivery-pause";

export function slackReactionRenderer(
  app: Pick<AppContext, "config" | "sql">,
  message: {
    channelId: string;
    conversationId: string;
    messageTs: SlackMessageTs;
  },
): ReactionRenderer {
  return async (emoji) => {
    if (await isThreadDeliveryPaused(app, message.conversationId)) return false;
    await addReactionToMessage(app, {
      channelId: message.channelId,
      timestamp: message.messageTs,
      emoji,
    });
    return true;
  };
}
