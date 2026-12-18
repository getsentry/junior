import type {
  AfterMcpToolHookContext,
  PluginCache,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readLinearResult } from "./mcp-result.js";

const TEAM_TTL_MS = 30 * 60 * 1000;
const LEARNED_MAX = 50;
export const LINEAR_ISSUE_KEY = /^([A-Z][A-Z0-9]*)-\d+$/;
export const LINEAR_TEAM_KEY = /^[A-Z][A-Z0-9]*$/;

const issueKey = (uuid: string) => `issue-team:${uuid.toLowerCase()}`;
const teamKey = (uuid: string) => `team-key:${uuid.toLowerCase()}`;

export function isLinearUuid(value: string): boolean {
  return z.uuid().safeParse(value).success;
}

const listSchema = z.array(z.unknown());
const resultSchema = z
  .record(z.string(), z.unknown())
  .transform((result) => [
    result,
    result["issue"],
    ...Object.values(result).flatMap(
      (value) => listSchema.safeParse(value).data ?? [],
    ),
  ]);

const issueSchema = z
  .object({
    id: z.string().optional(),
    uuid: z.uuid().optional(),
    identifier: z.string().optional(),
    type: z.literal("Issue").optional(),
    entityName: z.literal("Issue").optional(),
  })
  .transform(({ id, uuid, identifier }) => ({
    uuid: uuid ?? (id && isLinearUuid(id) ? id : undefined),
    key: LINEAR_ISSUE_KEY.exec(identifier ?? id ?? "")?.[1],
  }));

const withTeam = z.object({ team: z.unknown() });
const teamSchema = z.object({
  id: z.uuid(),
  key: z.string().regex(LINEAR_TEAM_KEY),
  type: z.literal("Team").optional(),
  entityName: z.literal("Team").optional(),
});

function learned(candidates: unknown[]) {
  const issues = new Map<string, string>();
  const teams = new Map<string, string>();
  for (const candidate of candidates) {
    const issue = issueSchema.safeParse(candidate).data;
    if (issue?.uuid && issue.key) issues.set(issueKey(issue.uuid), issue.key);
    const nested = withTeam.safeParse(candidate).data;
    for (const value of [candidate, nested?.team]) {
      const team = teamSchema.safeParse(value).data;
      if (team) teams.set(teamKey(team.id), team.key);
    }
  }
  return [...teams, ...issues];
}

export async function rememberTeams(
  ctx: AfterMcpToolHookContext,
): Promise<void> {
  const result = readLinearResult(ctx.result, resultSchema);
  if (!result.success) return;
  await Promise.all(
    learned(result.data)
      .slice(0, LEARNED_MAX)
      .map(
        async ([cacheKey, team]) =>
          await ctx.cache.update<string>(cacheKey, () => ({
            value: team,
            ttlMs: TEAM_TTL_MS,
          })),
      ),
  );
}

export async function issueTeam(
  cache: PluginCache,
  uuid: string,
): Promise<string | undefined> {
  return await cache.get<string>(issueKey(uuid));
}

export async function teamKeyById(
  cache: PluginCache,
  uuid: string,
): Promise<string | undefined> {
  return await cache.get<string>(teamKey(uuid));
}
