// Which Destination a Conversation write may name. The SQL store applies
// it on each write, and core's Slack ingress before it stores an input.
import type { Destination } from "@sentry/junior-plugin-api";
import { sameDestination } from "@/chat/destination";
import { isTopLevel } from "./kind-behavior";
import type { Conversation } from "./store";

/**
 * Return whether `destination` agrees with the stored Conversation's, or
 * the Conversation keeps its own, as a write would.
 */
export function conversationTakesDestination(
  existing: Conversation | undefined,
  destination: Destination,
): boolean {
  return (
    !existing ||
    keepsStoredDestination(existing) ||
    !existing.destination ||
    sameDestination(existing.destination, destination)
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
  if (existing && !conversationTakesDestination(existing, destination)) {
    throw new Error(
      `Conversation destination changed for ${existing.conversationId}`,
    );
  }
}
