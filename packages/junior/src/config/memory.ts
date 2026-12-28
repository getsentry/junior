import * as z from "zod";
import { toOptionalTrimmed } from "@/config/optional-string";
import type { Env } from "@/config/fields";

export const memorySchema = z
  .strictObject({
    disableRecall: z.boolean().optional(),
    disableExtraction: z.boolean().optional(),
    modelId: z.string().optional(),
  })
  .prefault({});

export function readMemoryEnv(env: Env): z.input<typeof memorySchema> {
  return { modelId: toOptionalTrimmed(env["AI_MEMORY_MODEL"]) };
}
