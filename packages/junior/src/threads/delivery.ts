import type { User } from "@sentry/junior-plugin-api";
import {
  canPauseThreadDelivery,
  pauseThreadDelivery,
  resumeThreadDelivery,
} from "@/threads/delivery-pause";
import type { AppContext } from "@/app/context-types";
import { runBestEffort } from "@/chat/logging";
import { pushThreadInboxItemsNow } from "@/chat/notifications/inbox-item-push";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { postSlackDetachNotice } from "@/chat/slack/detach-notice";
import { throwApiError } from "@/api/http";
import { readThreadAccessFromSql } from "./access";

/**
 * Detach a root from its Location, or attach it again. Only a participant
 * can change it, the same as rename. A mention in the Location attaches it
 * again too. Each detach tells the Slack thread once. Each change pushes
 * the open items of the Conversation without the Slack card wait.
 */
export async function setThreadDeliveryForViewer(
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
  threadId: string,
  body: { paused: boolean },
): Promise<{ paused: boolean }> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  const thread = access.get(threadId)?.isParticipant
    ? await app.stores.conversations.get({ conversationId: threadId })
    : undefined;
  if (!thread) throwApiError(404, "Conversation not found.");
  if (!canPauseThreadDelivery(thread)) {
    throwApiError(409, "Only a conversation with a Slack thread can detach.");
  }
  if (body.paused) {
    const detached = await pauseThreadDelivery(app, threadId);
    const location = thread.location;
    if (detached && location?.provider === "slack") {
      // Best-effort: the detach is saved, and a retry would not post again.
      await runBestEffort(
        () =>
          runWithSlackInstallation(app, {
            adapter: app.slackAdapter(),
            installation: { teamId: location.teamId },
            task: () =>
              postSlackDetachNotice(app, {
                actorName: viewer.displayName ?? viewer.email,
                conversationId: threadId,
                location,
              }),
          }),
        "conversation.detach_notice.failed",
        { "app.conversation.id": threadId },
      );
    }
    if (detached) await pushThreadInboxItemsNow(app, threadId);
  } else if (await resumeThreadDelivery(app, threadId)) {
    await pushThreadInboxItemsNow(app, threadId);
  }
  return { paused: body.paused };
}
