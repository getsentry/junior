import * as z from "zod";
import { artifactCommentsSchema } from "@/artifacts/comments";
import { MAX_INPUT_ATTACHMENTS } from "@/chat/attachments/input";
import { threadTitleSchema } from "./title";

/** Client key that makes a retried send the same Message. */
export const idempotencyKeySchema = z.string().trim().min(1).max(200);

export const createThreadMessageBodySchema = z
  .object({
    idempotencyKey: idempotencyKeySchema,
    message: z.string().trim().max(32_000),
    /** Comments on selections in an artifact's dev preview. */
    artifactComments: artifactCommentsSchema.optional(),
    /** Uploads from `POST /api/attachment-uploads`. */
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
  /** Saved title. Title generation runs only when it is omitted. */
  title: threadTitleSchema.optional(),
  /** New roots default public. Private roots stay participant-only. */
  visibility: z.enum(["private", "public"]).optional(),
  /**
   * Start the root in this Space. The viewer must be a member, and the
   * root must be public: every Space is public.
   */
  spaceId: z.string().uuid().optional(),
});

// Not strict: the send routes also return what a client needs to follow
// the reply. A client that needs only these fields ignores the rest.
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
