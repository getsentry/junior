import type { SlackLocation, User } from "@sentry/junior-plugin-api";
import {
  canPauseConversationDelivery,
  pauseConversationDelivery,
  resumeConversationDelivery,
} from "@/chat/conversations/delivery-pause";
import type { AppContext } from "@/app/context-types";
import { runBestEffort } from "@/chat/logging";
import { pushConversationInboxItemsNow } from "@/chat/notifications/inbox-item-push";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { postSlackDetachNotice } from "@/chat/slack/detach-notice";
import { throwApiError } from "../http";
import type {
  ConversationDeliveryBody,
  ConversationDeliveryResponse,
} from "../schema/conversation-delivery";
import { readConversationAccessFromSql } from "./access";

/**
 * Post a notice to a root's Slack thread after a saved change, in the
 * thread's Slack installation. Best-effort: the change is saved, and a retry
 * would not post again.
 */
export async function postSlackThreadNotice(
  app: Pick<AppContext, "slackAdapter" | "state">,
  args: {
    conversationId: string;
    failureEvent:
      | "conversation.detach_notice.failed"
      | "conversation.moved_notice.failed"
      | "conversation.published_notice.failed";
    location: SlackLocation;
    post: () => Promise<void>;
  },
): Promise<void> {
  await runBestEffort(
    () =>
      runWithSlackInstallation(app, {
        adapter: app.slackAdapter(),
        installation: { teamId: args.location.teamId },
        task: args.post,
      }),
    args.failureEvent,
    { "app.conversation.id": args.conversationId },
  );
}

/**
 * Detach a root from its Location, or attach it again. Only a participant
 * can change it, the same as rename. A mention in the Location attaches it
 * again too. Each detach tells the Slack thread once. Each change pushes
 * the open items of the Conversation without the Slack card wait.
 */
export async function setConversationDeliveryForViewer(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  viewer: User,
  conversationId: string,
  body: ConversationDeliveryBody,
): Promise<ConversationDeliveryResponse> {
  const access = await readConversationAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  const conversation = access.get(conversationId)?.isParticipant
    ? await app.stores.conversations.get({ conversationId })
    : undefined;
  if (!conversation) throwApiError(404, "Conversation not found.");
  if (!canPauseConversationDelivery(conversation)) {
    throwApiError(409, "Only a conversation with a Slack thread can detach.");
  }
  if (body.paused) {
    const detached = await pauseConversationDelivery(app, conversationId);
    const location = conversation.location;
    if (detached && location?.provider === "slack") {
      await postSlackThreadNotice(app, {
        conversationId,
        failureEvent: "conversation.detach_notice.failed",
        location,
        post: () =>
          postSlackDetachNotice(app, {
            actorName: viewer.displayName ?? viewer.email,
            conversationId,
            location,
          }),
      });
    }
    if (detached) await pushConversationInboxItemsNow(app, conversationId);
  } else if (await resumeConversationDelivery(app, conversationId)) {
    await pushConversationInboxItemsNow(app, conversationId);
  }
  return { paused: body.paused };
}
