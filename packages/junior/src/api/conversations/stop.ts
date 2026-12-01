import type { User } from "@sentry/junior-plugin-api";
import { stopConversation } from "@/chat/conversations/stop";
import { webActorUserIds } from "@/chat/conversations/legacy-web-actor-id";
import { legacyWebMailboxMetadataSchema } from "@/chat/conversations/web-mailbox";
import type { AppContext } from "@/app/context-types";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { clearSlackPendingReactions } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/store";
import { throwApiError } from "../http";
import type { StopConversationTurnResponse } from "../schema/conversation-stop";
import { readConversationAccessFromSql } from "./access";

/**
 * Stop one Conversation for a participant: its active Turn, its session, and
 * every child agent below it.
 *
 * The stop also removes the human messages queued before it. The viewer's own
 * web text comes back in the response so the dashboard can restore it to the
 * composer instead of losing it.
 */
export async function stopConversationTurnForViewer(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  viewer: User,
  conversationId: string,
  services: { queue: ConversationWorkQueue },
): Promise<StopConversationTurnResponse> {
  const conversationStore = app.stores.conversations;
  const conversation = await conversationStore.get({ conversationId });
  if (!conversation) {
    throwApiError(404, "Conversation not found.");
  }

  const access = await readConversationAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  // A non-participant learns nothing, not even that the Conversation exists.
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }

  try {
    const result = await stopConversation(app, {
      conversationId,
      conversationStore,
      queue: services.queue,
    });
    if (result.status !== "requested") {
      return {
        conversationId,
        status: "no_work",
        stoppedInboundMessageIds: [],
        stoppedMessages: [],
      };
    }
    await clearSlackPendingReactions(app, {
      state: app.state,
      getSlackAdapter: () => app.slackAdapter(),
      messages: result.pendingMessages,
    });
    return {
      conversationId,
      status: "requested",
      stoppedInboundMessageIds: result.pendingMessages.map(
        (message) => message.inboundMessageId,
      ),
      stoppedMessages: viewerWebMessages(result.pendingMessages, viewer),
    };
  } catch (error) {
    throwApiError(500, "Unable to stop the active turn.", error);
  }
}

function viewerWebMessages(
  messages: readonly InboundMessage[],
  viewer: User,
): StopConversationTurnResponse["stoppedMessages"] {
  const viewerUserIds = webActorUserIds(viewer);
  return messages.flatMap((message) => {
    if (message.source !== "web") return [];
    const metadata = legacyWebMailboxMetadataSchema.safeParse(
      message.input.metadata,
    );
    if (!metadata.success) return [];
    if (!viewerUserIds.includes(metadata.data.authorUserId)) return [];
    const text = message.input.text.trim();
    return text ? [{ inboundMessageId: message.inboundMessageId, text }] : [];
  });
}
