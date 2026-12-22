import * as z from "zod";
import type { Env } from "@/config/fields";

export const apnsSchema = z
  .strictObject({
    keyId: z.string().optional(),
    privateKey: z.string().optional(),
    teamId: z.string().optional(),
    topic: z.string().optional(),
  })
  .prefault({});

export function readApnsEnv(env: Env) {
  return {
    keyId: env["JUNIOR_APNS_KEY_ID"]?.trim(),
    privateKey: env["JUNIOR_APNS_PRIVATE_KEY"]?.trim(),
    teamId: env["JUNIOR_APNS_TEAM_ID"]?.trim(),
    topic: env["JUNIOR_APNS_TOPIC"]?.trim(),
  };
}
