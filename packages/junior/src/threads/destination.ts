import { createHash } from "node:crypto";
import {
  localDestinationSchema,
  type Destination,
  type LocalDestination,
} from "@sentry/junior-plugin-api";

function requireLocalDestination(conversationId: string): LocalDestination {
  const parsed = localDestinationSchema.safeParse({
    platform: "local",
    conversationId,
  });
  if (!parsed.success) {
    throw new Error(`Invalid local conversation id: ${conversationId}`);
  }
  return parsed.data;
}

export function resolveThreadDestination(args: {
  conversationId: string;
  existing?: Destination | undefined;
}): Destination {
  return args.existing ?? requireLocalDestination(args.conversationId);
}

export function ownLocalDestination(conversationId: string): LocalDestination {
  const own = localDestinationSchema.safeParse({
    platform: "local",
    conversationId,
  });
  if (own.success) return own.data;
  const hex = createHash("sha256")
    .update(conversationId)
    .digest("hex")
    .slice(0, 32);
  return requireLocalDestination(`local:conversation:${hex}`);
}
