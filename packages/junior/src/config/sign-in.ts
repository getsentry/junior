import * as z from "zod";
import type { Env } from "@/config/fields";

export const signInSchema = z
  .strictObject({
    allowedDomains: z.string().optional(),
    dashboardAuthRequired: z.boolean().default(true),
    googleClientId: z.string().optional(),
    googleClientSecret: z.string().optional(),
    secret: z.string().optional(),
    trustedOrigins: z.string().optional(),
  })
  .prefault({});

export function readSignInEnv(env: Env) {
  if (env["JUNIOR_DASHBOARD_GOOGLE_DOMAINS"]?.trim()) {
    throw new Error(
      "JUNIOR_DASHBOARD_GOOGLE_DOMAINS was removed; set JUNIOR_ALLOWED_DOMAINS instead",
    );
  }
  return {
    allowedDomains: env["JUNIOR_ALLOWED_DOMAINS"],
    dashboardAuthRequired:
      env["JUNIOR_DASHBOARD_AUTH_REQUIRED"]?.trim() !== "false",
    googleClientId: env["GOOGLE_CLIENT_ID"],
    googleClientSecret: env["GOOGLE_CLIENT_SECRET"],
    secret: env["BETTER_AUTH_SECRET"] ?? env["JUNIOR_SECRET"],
    trustedOrigins: env["JUNIOR_DASHBOARD_TRUSTED_ORIGINS"],
  };
}
