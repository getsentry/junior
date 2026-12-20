import type { Destination } from "@sentry/junior-plugin-api";
import { threadTakesDestination } from "@/threads/destination-rule";
import { claimProviderThread } from "@/threads/sql/bindings";
import { startLocationSlackThread } from "@/threads/sql/location";
import { createSqlStore } from "@/threads/sql/store";
import type { HostEngineContext } from "@/turn-steps/engine-context";

export async function compat__bindReplySlackThread(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    threadId: string;
    destination: Destination;
    providerThreadId: string;
  },
): Promise<void> {
  const { destination } = args;
  if (
    destination.platform !== "slack" ||
    !threadTakesDestination(
      await createSqlStore(executor, state).get({
        threadId: args.threadId,
      }),
      destination,
    )
  ) {
    return;
  }
  const binding = {
    threadId: args.threadId,
    provider: "slack",
    providerTenantId: destination.teamId,
    providerDestinationId: destination.channelId,
    providerThreadId: args.providerThreadId,
  };
  if (await claimProviderThread(executor, binding)) {
    await startLocationSlackThread(executor, binding);
  }
}
