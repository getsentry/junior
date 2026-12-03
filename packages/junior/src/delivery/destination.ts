// The Destination of an outbox row that goes to another Conversation's core
// inbox, such as a child agent's update to its parent. Only the host writes
// and reads it, so plugin-api's Destination does not name it.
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
