/**
 * The team of a Linear issue that a write names only by its UUID, for
 * Guardian. Junior learns it from Linear's own issue results, never from a
 * tool's input.
 */
import type {
  AfterMcpToolHookContext,
  PluginCache,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readLinearResult } from "./issue-card.js";

// A move to another team changes the team, so a learned team expires soon.
const ISSUE_TEAM_TTL_MS = 30 * 60 * 1000;
/** An exact Linear issue key, such as `PY-12`. Group 1 is the team key. */
export const LINEAR_ISSUE_KEY = /^([A-Z][A-Z0-9]*)-\d+$/;

// Hosted MCP puts the display identifier in `id` and Linear's id in `uuid`.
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

/** Whether a value is a UUID, the form Linear's own issue id takes. */
export function isLinearUuid(value: string): boolean {
  return z.uuid().safeParse(value).success;
}

/** Remember the team of the issue that `get_issue` or `save_issue` returns. */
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

/** The team key of the issue with this UUID, when Junior read it recently. */
export async function issueTeam(
  cache: PluginCache,
  uuid: string,
): Promise<string | undefined> {
  return await cache.get<string>(cacheKey(uuid));
}
