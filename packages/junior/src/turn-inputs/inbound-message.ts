import { destinationSchema, webActorSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { artifactCommentsSchema } from "@/threads/artifact-comments";
import { inboxItemChangeRecordSchema } from "@/threads/inbox-item-change";
import { runtimeInputSchema } from "@/turn-records/input-payload";

const inboundMessageSourceSchema = z.enum([
  "api",
  "internal",
  "local",
  "plugin",
  "event",
  "scheduler",
  "slack",
  "web",
]);

export type Source = z.output<typeof inboundMessageSourceSchema>;

const agentInputSchema = z
  .object({
    actor: webActorSchema.optional(),
    artifactComments: artifactCommentsSchema.optional(),
    attachments: z.array(z.unknown()).optional(),
    authorId: z.string().min(1).optional(),
    authorIdentityId: z.string().min(1).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    reviewItemChange: inboxItemChangeRecordSchema.optional(),
    runtimeInput: runtimeInputSchema.optional(),
    text: z.string(),
  })
  .strict()
  .refine(
    (input) =>
      input.text.trim() || input.attachments?.length || input.artifactComments,
    { message: "agent input requires text, attachments, or comments" },
  );

export type AgentInput = z.output<typeof agentInputSchema>;

const inboundMessageDeliverySchema = z.enum(["defer", "interrupt"]);

export type InboundMessageDelivery = z.output<
  typeof inboundMessageDeliverySchema
>;

const traceContextSchema = z
  .object({
    baggage: z.string().optional(),
    sentryTrace: z.string().min(1),
  })
  .optional()
  .catch(undefined);

export const inboundMessageSchema = z
  .object({
    attemptCount: z.number().finite().optional(),
    threadId: z.string().refine((value) => value.trim().length > 0),
    createdAtMs: z.number().finite(),
    delivery: inboundMessageDeliverySchema,
    destination: destinationSchema.optional(),
    inboundMessageId: z.string().refine((value) => value.trim().length > 0),
    input: agentInputSchema,
    receivedAtMs: z.number().finite(),
    source: inboundMessageSourceSchema,
    traceContext: traceContextSchema,
  })
  .strict();

export type InboundMessage = z.output<typeof inboundMessageSchema>;

export type TraceContext = NonNullable<z.output<typeof traceContextSchema>>;

export type InboundMessageClaim = Pick<
  InboundMessage,
  "threadId" | "destination" | "inboundMessageId" | "source"
>;

export interface AppendInboundMessageResult {
  status: "appended" | "duplicate";
}

export type ChildTurnInbox = {
  write(message: InboundMessage): Promise<void>;
  wake(message: InboundMessage): Promise<void>;
};
