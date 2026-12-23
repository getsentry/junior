import * as z from "zod";

const signInRequestKeySchema = z
  .object({
    threadId: z.string().min(1).max(256),
    turnId: z.string().min(1).max(256),
    kind: z.enum(["mcp", "plugin"]),
    provider: z.string().regex(/^[a-z][a-z0-9-]*$/),
  })
  .strict();

const signInRequestSchema = signInRequestKeySchema
  .extend({
    label: z.string(),
    threadTitle: z.string().optional(),
    requestedAtMs: z.number().int().nonnegative(),
  })
  .strict();

export const signInRequestListSchema = z
  .object({ signInRequests: z.array(signInRequestSchema) })
  .strict();
