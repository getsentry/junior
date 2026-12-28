import { artifactCommentsSchema } from "@/threads/artifact-comments";
import * as z from "zod";
import { messageAttachmentSchema } from "@/chat/attachments/input";
import { inboxItemChangeRecordSchema } from "@/threads/inbox-item-change";
import { threadDetailReportSchema } from "./thread";
import { actorIdentitySchema } from "@/chat/identities/schema/actor-identity";

export const threadPendingMessageDeliverySchema = z.enum([
  "defer",
  "interrupt",
]);

export const threadPendingMessageSchema = z
  .object({
    actorIdentity: actorIdentitySchema.optional(),
    actorIdentityId: z.string().min(1).optional(),
    createdAt: z.string().datetime(),
    delivery: threadPendingMessageDeliverySchema,
    inboundMessageId: z.string().min(1),
    messageId: z.string().min(1),
    receivedAt: z.string().datetime(),
    role: z.literal("user"),
    source: z.enum(["slack", "web"]),
    text: z.string().optional(),
    mentions: z.array(actorIdentitySchema).optional(),
    attachments: z.array(messageAttachmentSchema).optional(),
    artifactComments: artifactCommentsSchema.optional(),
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

export const threadPendingAuthorizationSchema = z
  .object({
    authorizationUrl: z.string().url(),
    completionText: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

export const threadPendingMessagesReportSchema = z
  .object({
    authorizations: z.array(threadPendingAuthorizationSchema).min(1).optional(),
    threadId: z.string().min(1),
    generatedAt: z.string().datetime(),
    messages: z.array(threadPendingMessageSchema),
  })
  .strict();

export const threadDetailWithMailboxReportSchema =
  threadDetailReportSchema.extend({
    mailbox: threadPendingMessagesReportSchema,
  });

export const threadUnchangedDetailWithMailboxSchema = z
  .object({
    mailbox: threadPendingMessagesReportSchema,
    unchanged: z.literal(true),
  })
  .strict();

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

export const cancelThreadPendingMessagesResponseSchema = z
  .object({
    cancelledCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Messages dropped."),
    cancelledInboundMessageIds: z.array(z.string().min(1)),
    threadId: z.string().min(1),
  })
  .strict();

export const steerThreadPendingMessagesBodySchema = z
  .object({ inboundMessageIds: z.array(z.string().min(1)).min(1) })
  .strict();

export const steerThreadPendingMessagesResponseSchema = z
  .object({
    threadId: z.string().min(1),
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
