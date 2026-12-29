import * as z from "zod";
import { parseEnvList } from "@/config/env-list";

export const trustSchema = z
  .strictObject({
    allowedBotUserIds: z.array(z.string()).default([]),
    allowedDomains: z.array(z.string()).optional(),
    allowedEmails: z.array(z.string()).optional(),
  })
  .prefault({});

function normalizedList(values: readonly string[]): string[] {
  return [
    ...new Set(
      values.map((value) => value.trim().toLowerCase()).filter(Boolean),
    ),
  ];
}

export function deriveTrust(
  trust: z.output<typeof trustSchema>,
  allowedDomainsEnv: string | undefined,
) {
  return {
    allowedBotUserIds: trust.allowedBotUserIds,
    allowedDomains: normalizedList(
      trust.allowedDomains ??
        parseEnvList("JUNIOR_ALLOWED_DOMAINS", allowedDomainsEnv) ??
        [],
    ),
    ...(trust.allowedEmails
      ? { allowedEmails: normalizedList(trust.allowedEmails) }
      : undefined),
  };
}
