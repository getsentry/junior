import * as z from "zod";

export const apnsTokenSchema = z
  .object({
    bundleId: z.string().regex(/^[A-Za-z0-9.-]{1,155}$/, "Invalid bundle ID."),
    environment: z.enum(["development", "production"]),
    token: z.string().regex(/^[0-9a-f]{64,200}$/i, "Invalid device token."),
  })
  .strict();
