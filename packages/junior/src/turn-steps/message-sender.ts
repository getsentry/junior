import * as z from "zod";

export const inboundMessageSenderSchema = z
  .object({
    threadId: z.string().min(1),
    turnId: z.string().min(1),
  })
  .strict();

export type InboundMessageSender = z.output<typeof inboundMessageSenderSchema>;

export type InboundMessageSenders = Record<string, InboundMessageSender>;

export function readInboundMessageSender(message: {
  input: { metadata?: Record<string, unknown> | undefined };
}): InboundMessageSender | undefined {
  const parsed = inboundMessageSenderSchema.safeParse(
    message.input.metadata?.["sender"],
  );
  return parsed.success ? parsed.data : undefined;
}
