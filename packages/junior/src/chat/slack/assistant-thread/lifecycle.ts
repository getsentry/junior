import type { SlackAdapter } from "@chat-adapter/slack";
import { normalizeSlackConversationId } from "@/chat/slack/client";

interface AssistantThreadLifecycleEvent {
  channelId: string;
  threadTs: string;
  sourceChannelId?: string | undefined;
  getSlackAdapter: () => SlackAdapter;
}

async function syncAssistantThreadContext(
  event: AssistantThreadLifecycleEvent,
  options: { initialTitle: string | undefined },
): Promise<void> {
  const channelId = normalizeSlackConversationId(event.channelId);
  if (!channelId) {
    throw new Error("Assistant thread initialization requires a channel ID");
  }
  const slack = event.getSlackAdapter();
  if (options.initialTitle) {
    await slack.setAssistantTitle(
      channelId,
      event.threadTs,
      options.initialTitle,
    );
  }
  await slack.setSuggestedPrompts(channelId, event.threadTs, [
    {
      title: "Summarize thread",
      message: "Summarize the latest discussion in this thread.",
    },
    { title: "Draft a reply", message: "Draft a concise reply I can send." },
    {
      title: "Generate image",
      message: "Generate an image based on this conversation.",
    },
  ]);
}

/** Initialize a new Slack assistant thread, titled with the bot name. */
export async function initializeAssistantThread(
  event: AssistantThreadLifecycleEvent & { assistantName: string },
): Promise<void> {
  await syncAssistantThreadContext(event, {
    initialTitle: event.assistantName,
  });
}

/** Refresh Slack assistant thread context without resetting the thread title. */
export async function refreshAssistantThreadContext(
  event: AssistantThreadLifecycleEvent,
): Promise<void> {
  await syncAssistantThreadContext(event, { initialTitle: undefined });
}
