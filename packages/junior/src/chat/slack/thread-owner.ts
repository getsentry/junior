import type { AppContext } from "@/app/context-types";
import type { ConversationStore } from "@/chat/conversations/store";

/**
 * Return the Conversation bound to one Slack thread, such as an Automation
 * run that posted the thread. Slack input in a bound thread goes to that
 * Conversation. An unbound thread belongs to `slack:<channel>:<threadTs>`.
 */
export async function findSlackThreadOwnerId(
  app: Pick<AppContext, "stores">,
  args: {
    channelId: string;
    conversationStore?: ConversationStore;
    teamId: string;
    threadTs: string;
  },
): Promise<string | undefined> {
  const conversationStore = args.conversationStore ?? app.stores.conversations;
  return await conversationStore.getConversationIdByProviderConversation({
    provider: "slack",
    providerConversationId: args.threadTs,
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
  });
}
