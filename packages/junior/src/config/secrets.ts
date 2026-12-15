import * as z from "zod";
import type { Env } from "@/config/fields";

export const secretsSchema = z
  .strictObject({
    juniorSecret: z.string().optional(),
    schedulerSecret: z.string().optional(),
  })
  .prefault({});

export function readSecretsEnv(env: Env) {
  return {
    juniorSecret: env["JUNIOR_SECRET"]?.trim() || undefined,
    schedulerSecret:
      env["JUNIOR_SCHEDULER_SECRET"]?.trim() || env["CRON_SECRET"]?.trim(),
  };
}
