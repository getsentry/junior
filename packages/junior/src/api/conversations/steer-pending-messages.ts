import type { User } from "@sentry/junior-plugin-api";
import { webActorUserIds } from "@/chat/conversations/legacy-web-actor-id";
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "../http";
import type {
  SteerConversationPendingMessagesBody,
  SteerConversationPendingMessagesResponse,
} from "../schema/conversation-pending-messages";
import { readConversationAccessFromSql } from "./access";
import { compat__steerPendingMessages } from "./compat__steer-pending";

/**
 * Steer the viewer's own queued web messages into the conversation now.
 *
 * Only the author can steer a message. Ids that are not the viewer's queued
 * web messages, or that Junior already read, are left out of the result.
 */
export async function steerConversationPendingMessagesForViewer(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  viewer: User,
  conversationId: string,
  body: SteerConversationPendingMessagesBody,
): Promise<SteerConversationPendingMessagesResponse> {
  const conversation = await app.stores.conversations.get({ conversationId });
  if (!conversation) {
    throwApiError(404, "Conversation not found.");
  }

  const access = await readConversationAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(
      403,
      "Only conversation participants can steer queued messages.",
    );
  }

  const result = await compat__steerPendingMessages(app, {
    authorIds: webActorUserIds(viewer),
    conversationId,
    inboundMessageIds: body.inboundMessageIds,
  });
  return {
    conversationId,
    steeredInboundMessageIds: result.steeredInboundMessageIds,
  };
}
