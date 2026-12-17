import type { AppContext } from "@/app/context-types";
import type { AutomatedTurnLimitNotice } from "@/threads/automated-turn-limit";
import { logException } from "@/chat/logging";
import type { Source } from "@sentry/junior-plugin-api";
import { resolveSlackReplyTarget, sendSlackReply } from "@/chat/slack/reply";

function buildAutomatedTurnLimitResponse(
  notice: AutomatedTurnLimitNotice,
): string {
  return (
    `I paused automatic updates after ${notice.maxTurns} automated turns without a new message from you. ` +
    `Turns with no reply also count. ` +
    `Send a message or @mention me in this thread to continue.`
  );
}

export async function postAutomatedTurnLimitNotice(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  args: {
    threadId: string;
    notice: AutomatedTurnLimitNotice;
    source?: Source | undefined;
  },
): Promise<void> {
  try {
    const thread = await app.stores.conversations.get({
      threadId: args.threadId,
    });
    const location = thread?.parentThreadId ? undefined : thread?.location;
    if (
      location?.provider !== "slack" ||
      thread?.deliveryPausedAtMs !== undefined
    ) {
      return;
    }
    await sendSlackReply(app, {
      ...resolveSlackReplyTarget({
        destination: location,
        location,
        source: args.source,
      }),
      threadId: args.threadId,
      text: buildAutomatedTurnLimitResponse(args.notice),
    });
  } catch (error) {
    logException(error, "automated_turn_limit.notice.failed", {
      threadId: args.threadId,
    });
  }
}
