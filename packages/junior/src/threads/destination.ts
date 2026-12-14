import { createHash } from "node:crypto";
import {
  localDestinationSchema,
  type Destination,
  type LocalDestination,
} from "@sentry/junior-plugin-api";

function requireLocalDestination(threadId: string): LocalDestination {
  const parsed = localDestinationSchema.safeParse({
    platform: "local",
    conversationId: threadId,
  });
  if (!parsed.success) {
    throw new Error(`Invalid local conversation id: ${threadId}`);
  }
  return parsed.data;
}

/*
 * TODO(dcramer): Delete this module after Conversation and AgentRun use
 * Location, and web and event Turns no longer need a local Destination.
 */
export function resolveThreadDestination(args: {
  conversationId: string;
  existing?: Destination | undefined;
}): Destination {
  return args.existing ?? requireLocalDestination(args.conversationId);
}

export function ownLocalDestination(threadId: string): LocalDestination {
  const own = localDestinationSchema.safeParse({
    platform: "local",
    conversationId: threadId,
  });
  if (own.success) return own.data;
  const hex = createHash("sha256").update(threadId).digest("hex").slice(0, 32);
  return requireLocalDestination(`local:conversation:${hex}`);
}
