import { actorSchema, sourceSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";

const nonEmptyStringSchema = z.string().min(1);

export const memoryRuntimeContextSchema = z
  .object({
    threadId: nonEmptyStringSchema.optional(),
    locationId: nonEmptyStringSchema.optional(),
    actor: actorSchema.optional(),
    source: sourceSchema,
    userId: nonEmptyStringSchema.optional(),
  })
  .strict();

export type MemoryRuntimeContext = z.output<typeof memoryRuntimeContextSchema>;
