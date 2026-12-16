import * as z from "zod";

export const MAX_ATTACHMENT_BYTES = 2_000_000_000;

export const MAX_ATTACHMENT_SIZE_LABEL = "2 GB";

export const MAX_INPUT_ATTACHMENTS = 10;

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

export const messageAttachmentSchema = z
  .object({
    id: z.string().min(1),
    filename: z.string().min(1),
    contentType: z.string().min(1),
    bytes: z.number().int().nonnegative(),
    pending: z.literal(true).optional(),
  })
  .strict();

export type MessageAttachment = z.output<typeof messageAttachmentSchema>;

export function readMessageAttachments(value: unknown): MessageAttachment[] {
  return messageAttachmentSchema.array().parse(value ?? []);
}
