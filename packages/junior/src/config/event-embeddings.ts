import * as z from "zod";

export const eventEmbeddingsSchema = z
  .strictObject({ enabled: z.boolean().optional() })
  .prefault({});
