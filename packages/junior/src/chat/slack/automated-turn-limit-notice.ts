/**
 * Slack render of the automated-turn limit notice
 * (`chat/conversations/automated-turn-limit.ts`). The post is best-effort:
 * a failed post must not fail the Turn or undo the hold.
 */
import type { AppContext } from "@/app/context-types";
import type { AutomatedTurnLimitNotice } from "@/chat/conversations/automated-turn-limit";
import { getConversationStore } from "@/chat/db";
import { logException } from "@/chat/logging";
import type { Source } from "@sentry/junior-plugin-api";
import { resolveSlackReplyTarget, sendSlackReply } from "@/chat/slack/reply";

// The thread is where the person continues.
function buildAutomatedTurnLimitResponse(
  notice: AutomatedTurnLimitNotice,
): string {
  return (
    `I paused automatic updates after ${notice.maxTurns} automated turns without a new message from you. ` +
    `Turns with no reply also count. ` +
    `Send a message or @mention me in this thread to continue.`
  );
}

/**
 * Post the notice to the Conversation's Slack thread. A Conversation with
 * no Slack Location, a child agent, and a thread that its Conversation
 * detached from get no post. The dashboard still shows the notice.
 */
export async function postAutomatedTurnLimitNotice(
  app: Pick<AppContext, "plugins" | "sql" | "state">,
  args: {
    conversationId: string;
    notice: AutomatedTurnLimitNotice;
    /** Source of the Turn that hit the limit. */
    source?: Source | undefined;
  },
): Promise<void> {
  try {
    const conversation = await getConversationStore().get({
      conversationId: args.conversationId,
    });
    // A child's Location is only a copy of its root's.
    const location = conversation?.parentConversationId
      ? undefined
      : conversation?.location;
    if (
      location?.provider !== "slack" ||
      conversation?.deliveryPausedAtMs !== undefined
    ) {
      return;
    }
    await sendSlackReply(app, {
      // The Location is the only Slack channel this path knows.
      ...resolveSlackReplyTarget({
        destination: location,
        location,
        source: args.source,
      }),
      conversationId: args.conversationId,
      text: buildAutomatedTurnLimitResponse(args.notice),
    });
  } catch (error) {
    logException(error, "automated_turn_limit.notice.failed", {
      conversationId: args.conversationId,
    });
  }
}
