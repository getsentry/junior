import * as z from "zod";

export const signInRequestKeySchema = z
  .object({
    threadId: z.string().min(1).max(256),
    turnId: z.string().min(1).max(256),
    kind: z.enum(["mcp", "plugin"]),
    provider: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .max(64),
  })
  .strict();

export const signInRequestSchema = signInRequestKeySchema
  .extend({
    label: z.string(),
    threadTitle: z.string().optional(),
    requestedAtMs: z.number().int().nonnegative(),
    linkLive: z.boolean(),
  })
  .strict();

export const signInRequestListSchema = z
  .object({ signInRequests: z.array(signInRequestSchema) })
  .strict();

export const connectSignInRequestResponseSchema = z.discriminatedUnion(
  "status",
  [
    z.object({ status: z.literal("resumed") }).strict(),
    z
      .object({
        status: z.literal("redirect"),
        authorizationUrl: z.string().url(),
      })
      .strict(),
  ],
);
