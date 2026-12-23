import type { ThreadsContext } from "@/threads/context";
import type { Destination } from "@sentry/junior-plugin-api";
import type { ThreadPrivacy } from "@/records/thread-values";

export async function resolveDestinationVisibility(
  app: Pick<ThreadsContext, "stores">,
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
  return await app.stores.threads.getDestinationVisibility({
    provider: "slack",
    providerDestinationId: args.destination.channelId,
    providerTenantId: args.destination.teamId,
  });
}
