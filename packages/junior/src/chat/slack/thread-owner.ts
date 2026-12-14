import type { AppContext } from "@/app/context-types";
import type { ThreadStore } from "@/threads/store";

export async function findSlackThreadOwnerId(
  app: Pick<AppContext, "stores">,
  args: {
    channelId: string;
    conversationStore?: ThreadStore;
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
