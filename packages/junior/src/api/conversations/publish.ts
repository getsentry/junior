import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { publishConversation } from "@/chat/conversations/publish";
import { pushConversationInboxItemsNow } from "@/chat/notifications/inbox-item-push";
import { postSlackPublishedNotice } from "@/chat/slack/detach-notice";
import { throwApiError } from "../http";
import type { PublishConversationResponse } from "../schema/conversation-publish";
import { readConversationAccessFromSql } from "./access";
import { postSlackThreadNotice } from "./delivery";

/**
 * Make a private root public, once. Only a participant publishes it. It
 * leaves its Slack thread for good, and the thread hears about it once.
 */
export async function publishConversationForViewer(
  app: AppContext,
  viewer: User,
  conversationId: string,
): Promise<PublishConversationResponse> {
  const access = await readConversationAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const result = await publishConversation(app, conversationId);
  if (result.status === "not_found") {
    throwApiError(
      409,
      "Only a top-level conversation that is not in a Space can be made public.",
    );
  }
  if (result.status === "busy") {
    throwApiError(409, "Slack is busy with this thread. Try again.");
  }
  const location = result.status === "published" ? result.location : undefined;
  if (location?.provider === "slack") {
    await postSlackThreadNotice(app, {
      conversationId,
      failureEvent: "conversation.published_notice.failed",
      location,
      post: async () => {
        // Replies without a mention no longer join any Conversation.
        if (location.threadTs) {
          await app.state.unsubscribe(
            `slack:${location.channelId}:${location.threadTs}`,
          );
        }
        await postSlackPublishedNotice(app, {
          actorName: viewer.displayName ?? viewer.email,
          conversationId,
          location,
        });
      },
    });
  }
  // Open items no longer wait for a Slack card.
  if (location) await pushConversationInboxItemsNow(app, conversationId);
  return { visibility: "public" };
}
