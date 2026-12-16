import * as z from "zod";
import { artifactCommentsSchema } from "@/artifacts/comments";
import { MAX_INPUT_ATTACHMENTS } from "@/chat/attachments/input";
import { threadTitleSchema } from "./title";

export const idempotencyKeySchema = z.string().trim().min(1).max(200);

export const MAX_WEB_MESSAGE_CHARS = 32_000;

export const createThreadMessageBodySchema = z
  .object({
    idempotencyKey: idempotencyKeySchema,
    message: z.string().trim().max(MAX_WEB_MESSAGE_CHARS),
    artifactComments: artifactCommentsSchema.optional(),
    uploadIds: z
      .array(z.string().min(1).max(64))
      .max(MAX_INPUT_ATTACHMENTS)
      .optional(),
  })
  .strict()
  .refine(
    (body) =>
      Boolean(body.message || body.uploadIds?.length || body.artifactComments),
    "Add a message or a file.",
  );

export const createThreadBodySchema = createThreadMessageBodySchema.safeExtend({
  title: threadTitleSchema.optional(),
  visibility: z.enum(["private", "public"]).optional(),
  spaceId: z.string().uuid().optional(),
});

export const acceptedThreadMessageSchema = z.object({
  threadId: z.string().min(1),
  messageId: z.string().min(1),
  status: z.enum(["accepted", "duplicate"]),
});

export type CreateThreadBody = z.infer<typeof createThreadBodySchema>;
export type CreateThreadMessageBody = z.infer<
  typeof createThreadMessageBodySchema
>;
export type AcceptedThreadMessage = z.infer<typeof acceptedThreadMessageSchema>;
