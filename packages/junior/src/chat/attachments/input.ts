import * as z from "zod";

/**
 * Largest file that Junior stores from Slack or the web, or loads into the
 * sandbox. Every path streams the bytes, so the cap bounds transfer time and
 * sandbox disk use, not memory. Sizes are Postgres `integer`s, below 2^31.
 */
export const MAX_ATTACHMENT_BYTES = 2_000_000_000;
/** `MAX_ATTACHMENT_BYTES` for people to read. */
export const MAX_ATTACHMENT_SIZE_LABEL = "2 GB";
/** Most files on one web Message, as in one Slack message. */
export const MAX_INPUT_ATTACHMENTS = 10;

/** File facts that a browser declares before it uploads the bytes. */
export const inputFileSchema = z
  .object({
    filename: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .describe("File name, such as `screenshot.png`."),
    contentType: z
      .string()
      .trim()
      .toLowerCase()
      .max(127)
      .regex(/^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*$/)
      .describe("Media type of the file, such as `image/png`."),
    bytes: z
      .number()
      .int()
      .min(1)
      .max(MAX_ATTACHMENT_BYTES)
      .describe("Exact size of the file in bytes."),
  })
  .strict();

export type InputFile = z.output<typeof inputFileSchema>;

/** Safe attachment facts shared by mailbox input and transcript messages. */
export const messageAttachmentSchema = z
  .object({
    id: z.string().min(1),
    filename: z.string().min(1),
    contentType: z.string().min(1),
    bytes: z.number().int().nonnegative(),
    /**
     * True for a large Slack file that Junior has not stored yet. A
     * dashboard read downloads it from Slack, so it has no preview.
     */
    pending: z.literal(true).optional(),
  })
  .strict();

export type MessageAttachment = z.output<typeof messageAttachmentSchema>;

/** Read attachment metadata without exposing object storage keys or bytes. */
export function readMessageAttachments(value: unknown): MessageAttachment[] {
  return messageAttachmentSchema.array().parse(value ?? []);
}
