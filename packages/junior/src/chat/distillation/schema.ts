import * as z from "zod";

export const contextDistillationSchema = z
  .object({ enabled: z.boolean() })
  .strict();
