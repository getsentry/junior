import * as z from "zod";

export const inboundMessageSenderSchema = z
  .object({
    conversationId: z.string().min(1),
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

export function withMessageSenders(
  senders: InboundMessageSenders | undefined,
  messages: readonly {
    inboundMessageId: string;
    input: { metadata?: Record<string, unknown> | undefined };
  }[],
): InboundMessageSenders | undefined {
  let next = senders;
  for (const message of messages) {
    const sender = readInboundMessageSender(message);
    if (sender && !next?.[message.inboundMessageId]) {
      next = { ...next, [message.inboundMessageId]: sender };
    }
  }
  return next;
}

export function normalizeMessageSenders(
  value: unknown,
): InboundMessageSenders | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const senders: InboundMessageSenders = {};
  for (const [id, raw] of Object.entries(value)) {
    const parsed = inboundMessageSenderSchema.safeParse(raw);
    if (parsed.success) senders[id] = parsed.data;
  }
  return Object.keys(senders).length ? senders : undefined;
}
