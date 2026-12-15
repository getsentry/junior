import * as z from "zod";
import { parseEnvList } from "@/config/env-list";

export const trustSchema = z
  .strictObject({
    allowedBotUserIds: z.array(z.string()).default([]),
    allowedDomains: z.array(z.string()).optional(),
    allowedGroups: z.array(z.string()).default([]),
    credentialProbingGroups: z.array(z.string()).default([]),
  })
  .prefault({});

function normalizeList(values: readonly string[]): string[] {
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
    allowedDomains: normalizeList(
      trust.allowedDomains ??
        parseEnvList("JUNIOR_ALLOWED_DOMAINS", allowedDomainsEnv) ??
        [],
    ),
    allowedGroups: normalizeList(trust.allowedGroups),
    credentialProbingGroups: normalizeList(trust.credentialProbingGroups),
  };
}
