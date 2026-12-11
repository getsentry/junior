import type { AppContext } from "@/app/context-types";
import type { Destination } from "@sentry/junior-plugin-api";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";

/** Read confirmed visibility from the current signal or persisted destination. */
export async function resolveDestinationVisibility(
  app: Pick<AppContext, "stores">,
  args: {
    destination: Destination;
    visibility?: ConversationPrivacy | undefined;
  },
): Promise<ConversationPrivacy | undefined> {
  if (args.visibility) {
    return args.visibility;
  }
  if (args.destination.platform === "local") {
    return "private";
  }
  return await app.stores.conversations.getDestinationVisibility({
    provider: "slack",
    providerDestinationId: args.destination.channelId,
    providerTenantId: args.destination.teamId,
  });
}
