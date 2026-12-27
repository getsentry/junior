import * as z from "zod";
import { connectionParamsSchema } from "./connection";

export const signInRequestSchema = z
  .object({
    turnId: z.string(),
    kind: z.enum(["mcp", "plugin"]),
    provider: z.string(),
    label: z.string(),
    threadId: z.string(),
    threadTitle: z.string(),
  })
  .strict();

export const connectSignInRequestParamsSchema = connectionParamsSchema
  .extend({
    turnId: z.string().uuid(),
    kind: z.literal("plugin"),
  })
  .strict();

export const signInRequestListSchema = z
  .object({ signInRequests: z.array(signInRequestSchema) })
  .strict();
