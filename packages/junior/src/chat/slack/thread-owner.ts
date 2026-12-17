import type { AppContext } from "@/app/context-types";
import type { ThreadStore } from "@/threads/store";

export async function findSlackThreadOwnerId(
  app: Pick<AppContext, "stores">,
  args: {
    channelId: string;
    threadStore?: ThreadStore;
    teamId: string;
    threadTs: string;
  },
): Promise<string | undefined> {
  const threadStore = args.threadStore ?? app.stores.threads;
  return await threadStore.getConversationIdByProviderConversation({
    provider: "slack",
    providerThreadId: args.threadTs,
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
  });
}
