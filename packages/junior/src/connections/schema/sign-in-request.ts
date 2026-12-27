import * as z from "zod";
import { connectionParamsSchema } from "./connection";

const signInKindSchema = z.enum(["mcp", "plugin"]);

export const signInRequestSchema = z
  .object({
    turnId: z.string(),
    kind: signInKindSchema,
    provider: z.string(),
    label: z.string(),
    threadId: z.string(),
    threadTitle: z.string(),
  })
  .strict();

export const connectSignInRequestParamsSchema = connectionParamsSchema
  .extend({
    turnId: z.string().uuid(),
    kind: signInKindSchema,
  })
  .strict();

export const signInRequestListSchema = z
  .object({ signInRequests: z.array(signInRequestSchema) })
  .strict();
