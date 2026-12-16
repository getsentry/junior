import type { AppContext } from "@/app/context-types";
import type { Destination } from "@sentry/junior-plugin-api";
import type { ThreadPrivacy } from "@/chat/thread-privacy";

export async function resolveDestinationVisibility(
  app: Pick<AppContext, "stores">,
  args: {
    destination: Destination;
    visibility?: ThreadPrivacy | undefined;
  },
): Promise<ThreadPrivacy | undefined> {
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
