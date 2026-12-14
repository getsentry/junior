import * as z from "zod";

export const threadDestinationSchema = z
  .object({
    platform: z.literal("conversation"),
    conversationId: z.string().min(1),
  })
  .strict();

export function threadDestination(
  threadId: string,
): z.output<typeof threadDestinationSchema> {
  return { platform: "conversation", conversationId: threadId };
}

export function threadDestinationKey(threadId: string): string {
  return `conversation:${threadId}`;
}

export const watchDestinationSchema = z
  .object({
    platform: z.literal("watch"),
    watchId: z.string().min(1),
  })
  .strict();

export function watchDestination(
  watchId: string,
): z.output<typeof watchDestinationSchema> {
  return { platform: "watch", watchId };
}

export function watchDestinationKey(watchId: string): string {
  return `watch:${watchId}`;
}
