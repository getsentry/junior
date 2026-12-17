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
  const threadStore = args.conversationStore ?? app.stores.conversations;
  return await threadStore.getConversationIdByProviderConversation({
    provider: "slack",
    providerThreadId: args.threadTs,
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
  });
}
