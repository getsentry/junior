import * as z from "zod";

export const objectPreviewImageSchema = z
  .object({
    src: z.string().startsWith("/api/images/"),
    srcSet: z.string().min(1),
  })
  .strict();
