import type {
  AfterMcpToolHookContext,
  PluginCache,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readLinearResult } from "./mcp-result.js";

const ISSUE_TEAM_TTL_MS = 30 * 60 * 1000;
export const LINEAR_ISSUE_KEY = /^([A-Z][A-Z0-9]*)-\d+$/;
export const LINEAR_TEAM_KEY = /^[A-Z][A-Z0-9]*$/;

const issueSchema = z.object({
  identifier: z.string().optional(),
  id: z.string().optional(),
  uuid: z.uuid(),
});
const issueResultSchema = z.union([
  issueSchema,
  z.object({ issue: issueSchema }).transform(({ issue }) => issue),
]);

const cacheKey = (uuid: string) => `issue-team:${uuid.toLowerCase()}`;

export function isLinearUuid(value: string): boolean {
  return z.uuid().safeParse(value).success;
}

export async function rememberIssueTeam(
  ctx: AfterMcpToolHookContext,
): Promise<void> {
  if (ctx.tool.name !== "get_issue" && ctx.tool.name !== "save_issue") return;
  const result = readLinearResult(ctx.result, issueResultSchema);
  if (!result.success) return;
  const { identifier, id, uuid } = result.data;
  const team = LINEAR_ISSUE_KEY.exec(identifier ?? id ?? "")?.[1];
  if (!team) return;
  await ctx.cache.update<string>(cacheKey(uuid), () => ({
    value: team,
    ttlMs: ISSUE_TEAM_TTL_MS,
  }));
}

export async function issueTeam(
  cache: PluginCache,
  uuid: string,
): Promise<string | undefined> {
  return await cache.get<string>(cacheKey(uuid));
}
