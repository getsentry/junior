// Which Destination a Conversation write may name. The SQL store applies
// it on each write, and core's Slack ingress before it stores an input.
import type { Destination } from "@sentry/junior-plugin-api";
import { sameDestination } from "@/chat/destination";
import { isTopLevel } from "./kind-behavior";
import type { Conversation } from "./store";

function assertSameConversationDestination(args: {
  conversationId: string;
  current: Destination | undefined;
  next: Destination;
}): void {
  if (!args.current || sameDestination(args.current, args.next)) {
    return;
  }
  throw new Error(
    `Conversation destination changed for ${args.conversationId}`,
  );
}

/**
 * Return whether a write keeps the stored Destination, whatever Destination
 * it names. A child stores its parent's. A local one is final: Slack input
 * in a thread that moved into a Space, or left one, does not reconnect it.
 */
export function keepsStoredDestination(
  existing: Conversation | undefined,
): boolean {
  return (
    existing !== undefined &&
    (!isTopLevel(existing) || existing.destination?.platform === "local")
  );
}

/**
 * Throws when `destination` conflicts with the stored Conversation's, unless
 * the Conversation keeps its own, as a write would.
 */
export function assertConversationTakesDestination(
  existing: Conversation | undefined,
  destination: Destination,
): void {
  if (!existing || keepsStoredDestination(existing)) return;
  assertSameConversationDestination({
    conversationId: existing.conversationId,
    current: existing.destination,
    next: destination,
  });
}
