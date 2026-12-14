import type { User } from "@sentry/junior-plugin-api";
import { webActorUserIds } from "@/threads/legacy-web-actor-id";
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "@/api/http";
import type {
  SteerThreadPendingMessagesBody,
  SteerThreadPendingMessagesResponse,
} from "./schema/pending-messages";
import { readThreadAccessFromSql } from "./access";
import { compat__steerPendingMessages } from "./compat__steer-pending";

export async function steerThreadPendingMessagesForViewer(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  viewer: User,
  conversationId: string,
  body: SteerThreadPendingMessagesBody,
): Promise<SteerThreadPendingMessagesResponse> {
  const conversation = await app.stores.conversations.get({ conversationId });
  if (!conversation) {
    throwApiError(404, "Conversation not found.");
  }

  const access = await readThreadAccessFromSql(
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
    threadId: conversationId,
    steeredInboundMessageIds: result.steeredInboundMessageIds,
  };
}
