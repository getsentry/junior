import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setConversationAutoArchive } from "./auto-archive";
import { pinConversation } from "./pin";
import { reportConversationRead } from "./read-position";
import type {
  UpdateConversationParticipantBody,
  UpdateConversationParticipantResponse,
} from "./schema/participant";
import { setConversationSubscription } from "./subscription";

/**
 * Apply each field that the body sets to the viewer's own settings in one
 * Conversation, in the order subscription, pin, auto-archive, read
 * position. Each change checks the viewer's access itself. The first change
 * that fails stops the request, and the changes before it stay.
 */
export async function updateConversationParticipant(
  app: Pick<AppContext, "plugins" | "sql">,
  viewer: User,
  conversationId: string,
  body: UpdateConversationParticipantBody,
): Promise<UpdateConversationParticipantResponse> {
  const response: UpdateConversationParticipantResponse = {};
  if (body.subscribed !== undefined) {
    const subscription = await setConversationSubscription(
      app,
      viewer,
      conversationId,
      { subscribed: body.subscribed },
    );
    response.subscribed = subscription.subscribed;
    response.archivedAt = subscription.archivedAt;
  }
  if (body.pinned !== undefined) {
    const pin = await pinConversation(app, viewer, conversationId, {
      pinned: body.pinned,
    });
    response.pinnedAt = pin.pinnedAt;
  }
  if (body.autoArchive !== undefined) {
    const autoArchive = await setConversationAutoArchive(
      app,
      viewer,
      conversationId,
      body.autoArchive,
    );
    response.autoArchive = autoArchive.autoArchive;
  }
  if (body.lastReadSeq !== undefined) {
    const read = await reportConversationRead(app, viewer, conversationId, {
      lastReadSeq: body.lastReadSeq,
    });
    response.lastReadSeq = read.lastReadSeq;
  }
  return response;
}
