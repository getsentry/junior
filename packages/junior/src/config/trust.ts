import * as z from "zod";
import { parseEnvList } from "@/config/env-list";

export const trustSchema = z
  .strictObject({
    allowedBotUserIds: z.array(z.string()).default([]),
    allowedDomains: z.array(z.string()).optional(),
  })
  .prefault({});

export function deriveTrust(
  trust: z.output<typeof trustSchema>,
  allowedDomainsEnv: string | undefined,
) {
  return {
    allowedBotUserIds: trust.allowedBotUserIds,
    allowedDomains: [
      ...new Set(
        (
          trust.allowedDomains ??
          parseEnvList("JUNIOR_ALLOWED_DOMAINS", allowedDomainsEnv) ??
          []
        )
          .map((value) => value.trim().toLowerCase())
          .filter(Boolean),
      ),
    ],
  };
}
