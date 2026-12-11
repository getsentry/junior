import { artifactCommentsSchema } from "@/artifacts/comments";
import * as z from "zod";
import { messageAttachmentSchema } from "@/chat/attachments/input";
import { inboxItemChangeRecordSchema } from "@/inbox/change-record";
import { actorIdentitySchema, threadDetailReportSchema } from "./thread";

/** Mailbox delivery mode for one accepted inbound message. */
export const threadPendingMessageDeliverySchema = z.enum([
  "defer",
  "interrupt",
]);

/** One accepted mailbox message that has not reached durable history yet. */
export const threadPendingMessageSchema = z
  .object({
    actorIdentity: actorIdentitySchema.optional(),
    /** Identity id of the author. Detail `authors` maps it to the person. */
    actorIdentityId: z.string().min(1).optional(),
    createdAt: z.string().datetime(),
    delivery: threadPendingMessageDeliverySchema,
    inboundMessageId: z.string().min(1),
    messageId: z.string().min(1),
    receivedAt: z.string().datetime(),
    role: z.literal("user"),
    source: z.enum(["slack", "web"]),
    text: z.string().optional(),
    /** People mentioned in the text, resolved at read time. */
    mentions: z.array(actorIdentitySchema).optional(),
    attachments: z.array(messageAttachmentSchema).optional(),
    /** Comments on selections in an artifact's dev preview. */
    artifactComments: artifactCommentsSchema.optional(),
    /** Inbox item change that this Message records. */
    reviewItemChange: inboxItemChangeRecordSchema.optional(),
    redacted: z.literal(true).optional(),
  })
  .strict()
  .superRefine((data, context) => {
    if ((data.text === undefined) === (data.redacted !== true)) {
      context.addIssue({
        code: "custom",
        message: "pending message content must be text or explicitly redacted",
      });
    }
    if (
      data.redacted &&
      (data.actorIdentity ||
        data.artifactComments ||
        data.attachments ||
        data.mentions ||
        data.reviewItemChange)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "redacted pending messages must not expose actor identity, comments, attachments, mentions, or an inbox item",
      });
    }
  });

/** Participant-only authorization prompt for a parked web turn. */
export const threadPendingAuthorizationSchema = z
  .object({
    authorizationUrl: z.string().url(),
    completionText: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

/** Bounded mailbox snapshot for one conversation transcript. */
export const threadPendingMessagesReportSchema = z
  .object({
    authorization: threadPendingAuthorizationSchema.optional(),
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    generatedAt: z.string().datetime(),
    messages: z.array(threadPendingMessageSchema),
  })
  .strict();

/** Detail report with the mailbox that was read before its history. */
export const threadDetailWithMailboxReportSchema =
  threadDetailReportSchema.extend({
    mailbox: threadPendingMessagesReportSchema,
  });

/**
 * Answer to a `mailbox=true` poll whose detail version still matches. The
 * client keeps its cached detail and takes the new mailbox.
 */
export const threadUnchangedDetailWithMailboxSchema = z
  .object({
    mailbox: threadPendingMessagesReportSchema,
    unchanged: z.literal(true),
  })
  .strict();

/** Optional filters for cancelling accepted mailbox rows. */
export const cancelThreadPendingMessagesBodySchema = z
  .object({
    inboundMessageIds: z
      .array(z.string().min(1))
      .min(1)
      .optional()
      .describe("Drop only these waiting messages."),
    receivedBefore: z
      .string()
      .datetime()
      .optional()
      .describe("Drop only the waiting messages received before this time."),
  })
  .strict();

/** Result of cancelling accepted human-facing mailbox rows. */
export const cancelThreadPendingMessagesResponseSchema = z
  .object({
    cancelledCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Messages dropped."),
    cancelledInboundMessageIds: z.array(z.string().min(1)),
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
  })
  .strict();

/** Queued web messages that the viewer wants Junior to read now. */
export const steerThreadPendingMessagesBodySchema = z
  .object({ inboundMessageIds: z.array(z.string().min(1)).min(1) })
  .strict();

/** Result of steering queued web messages into the conversation. */
export const steerThreadPendingMessagesResponseSchema = z
  .object({
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    steeredInboundMessageIds: z.array(z.string().min(1)),
  })
  .strict();

export type ThreadPendingMessageDelivery = z.infer<
  typeof threadPendingMessageDeliverySchema
>;
export type ThreadPendingMessage = z.infer<typeof threadPendingMessageSchema>;
export type ThreadPendingMessagesReport = z.infer<
  typeof threadPendingMessagesReportSchema
>;
export type CancelThreadPendingMessagesBody = z.infer<
  typeof cancelThreadPendingMessagesBodySchema
>;
export type CancelThreadPendingMessagesResponse = z.infer<
  typeof cancelThreadPendingMessagesResponseSchema
>;
export type SteerThreadPendingMessagesBody = z.infer<
  typeof steerThreadPendingMessagesBodySchema
>;
export type SteerThreadPendingMessagesResponse = z.infer<
  typeof steerThreadPendingMessagesResponseSchema
>;
