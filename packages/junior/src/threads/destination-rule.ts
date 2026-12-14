import type { Destination } from "@sentry/junior-plugin-api";
import { sameDestination } from "@/chat/destination";
import { isTopLevel } from "./kind-behavior";
import type { Thread } from "./store";

export function threadTakesDestination(
  existing: Thread | undefined,
  destination: Destination,
): boolean {
  return (
    !existing ||
    keepsStoredDestination(existing) ||
    !existing.destination ||
    sameDestination(existing.destination, destination)
  );
}

export function keepsStoredDestination(existing: Thread | undefined): boolean {
  return (
    existing !== undefined &&
    (!isTopLevel(existing) || existing.destination?.platform === "local")
  );
}

export function assertThreadTakesDestination(
  existing: Thread | undefined,
  destination: Destination,
): void {
  if (existing && !threadTakesDestination(existing, destination)) {
    throw new Error(
      `Conversation destination changed for ${existing.conversationId}`,
    );
  }
}
