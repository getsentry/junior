import { actorSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { credentialContextSchema } from "@/chat/credentials/context";
import type { InboundMessage } from "@/turn-inputs/inbound-message";

const parentMessageSchema = z
  .object({
    actor: actorSchema,
    actorIdentityId: z.string().min(1).optional(),
    requesterIdentityId: z.string().min(1).optional(),
    credentialContext: credentialContextSchema.optional(),
    fork: z.literal(true).optional(),
    kind: z.literal("parent_message"),
    parentThreadId: z.string().min(1),
    parentToolCallId: z.string().min(1),
  })
  .strict();

export type ParentMessage = z.output<typeof parentMessageSchema>;

export function readParentMessage(
  message: InboundMessage,
): ParentMessage | undefined {
  if (message.source !== "internal") {
    return undefined;
  }
  const parsed = parentMessageSchema.safeParse(message.input.metadata);
  return parsed.success ? parsed.data : undefined;
}
