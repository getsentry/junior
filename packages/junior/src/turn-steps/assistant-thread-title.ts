// The Slack title of an assistant thread for a core Turn. Main's Slack Turn
// gives the thread the Conversation title once (chat/providers/slack/turn.ts
// `titleProjection`); core does it after the Turn, once the title exists.
import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { resolveConversationTitle } from "@/chat/services/conversation-title";
import { maybeSyncAssistantTitle } from "@/chat/slack/assistant-thread/title";

/**
 * Sets the Slack title of the requester's assistant thread to the
 * Conversation title, once per thread. As main reads the message's
 * `thread_ts`, a top-level DM, whose thread is the message itself, is no
 * assistant thread and gets no title. A channel thread gets none either.
 */
export async function syncAssistantThreadTitle(
  app: Pick<AppContext, "conversationTitles" | "slackAdapter" | "stores">,
  conversationId: string,
  source: Source | undefined,
): Promise<void> {
  if (source?.kind !== "slack") return;
  if (!source.threadTs || source.threadTs === source.messageTs) return;
  const title = await resolveConversationTitle(app, { conversationId });
  if (!title) return;
  await maybeSyncAssistantTitle({
    channelId: source.channelId,
    getSlackAdapter: () => app.slackAdapter(),
    threadTs: source.threadTs,
    title,
  });
}
