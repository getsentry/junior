import {
  localDestinationSchema,
  type Destination,
  type LocalDestination,
} from "@sentry/junior-plugin-api";

/** Local tenant of dashboard Conversations. */
export const WEB_LOCAL_TENANT_ID = "web";

function requireLocalDestination(
  conversationId: string,
  tenantId: string | undefined,
): LocalDestination {
  return localDestinationSchema.parse({
    platform: "local",
    conversationId,
    ...(tenantId ? { tenantId } : undefined),
  });
}

/**
 * Keep a stored Destination, or create the temporary local Destination in
 * `tenantId`.
 *
 * TODO(dcramer): Delete this module after Conversation and AgentRun use
 * Location, and web and event Turns no longer need a local
 * Destination.
 */
export function resolveConversationDestination(args: {
  conversationId: string;
  existing?: Destination | undefined;
  tenantId?: string;
}): Destination {
  return (
    args.existing ?? requireLocalDestination(args.conversationId, args.tenantId)
  );
}

/**
 * Create the local Destination of a dashboard Conversation that needs its
 * own, such as one that leaves its Space.
 */
export function ownLocalDestination(conversationId: string): LocalDestination {
  return requireLocalDestination(conversationId, WEB_LOCAL_TENANT_ID);
}
