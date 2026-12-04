// The Destinations of outbox rows that go to another Conversation: a child
// agent's update to its parent's core inbox, and an agent update to a Watch.
// Only the host writes and reads them, so plugin-api's Destination does not
// name them.
import * as z from "zod";

/** A Destination that delivery appends to a Conversation's core inbox. */
export const conversationDestinationSchema = z
  .object({
    platform: z.literal("conversation"),
    conversationId: z.string().min(1),
  })
  .strict();

/** The Destination of the core inbox of `conversationId`. */
export function conversationDestination(
  conversationId: string,
): z.output<typeof conversationDestinationSchema> {
  return { platform: "conversation", conversationId };
}

/** The outbox key of the core inbox of `conversationId`. */
export function conversationDestinationKey(conversationId: string): string {
  return `conversation:${conversationId}`;
}

/** A Destination that delivery sends to one Watch as an agent update. */
export const watchDestinationSchema = z
  .object({
    platform: z.literal("watch"),
    watchId: z.string().min(1),
  })
  .strict();

/** The Destination of the Watch `watchId`. */
export function watchDestination(
  watchId: string,
): z.output<typeof watchDestinationSchema> {
  return { platform: "watch", watchId };
}

/** The outbox key of the Watch `watchId`. */
export function watchDestinationKey(watchId: string): string {
  return `watch:${watchId}`;
}
