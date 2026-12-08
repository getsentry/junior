/**
 * Find open pull requests from other Conversations that change the same
 * files as a pull request about to open. Two Conversations can start on the
 * same work at once, such as an Event automation and a person who asks about
 * one CI failure, and neither sees the other's pull request.
 */
import type { ToolRegistrationHookContext } from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import { githubApi, repoPath } from "./github-api.js";

/** Newest open pull requests to compare. Older ones are rarely a race. */
const MAX_CANDIDATES = 20;
const FILES_CONCURRENCY = 4;

const changedFilesSchema = z.array(z.object({ filename: z.string().min(1) }));
const compareSchema = z.object({ files: changedFilesSchema.default([]) });

function refPath(ref: string): string {
  return ref.split("/").map(encodeURIComponent).join("/");
}

/**
 * Return the numbers of open pull requests in the repository that Junior
 * opened from another Conversation and that change a file that `head`
 * changes against `base`. The check is optional, so a GitHub failure returns
 * none and never blocks pull request creation.
 */
export async function findOverlappingPullRequests(
  ctx: ToolRegistrationHookContext,
  input: {
    base: string;
    conversationId: string;
    head: string;
    repo: { name: string; owner: string; ref: string };
  },
): Promise<number[]> {
  const open = await ctx.codeChanges.list({
    repository: { name: input.repo.ref },
    state: "open",
  });
  // The list is oldest update first.
  const candidates = open
    .filter((change) => !change.conversationIds.includes(input.conversationId))
    .slice(-MAX_CANDIDATES);
  if (candidates.length === 0) return [];

  const api = repoPath(input.repo);
  const github = async <T>(
    operation: string,
    path: string,
    schema: z.ZodType<T>,
  ): Promise<T | undefined> => {
    const response = await githubApi(ctx.egress, { operation, path });
    if (!response.ok) {
      ctx.log.warn("github.pull_request.overlap_check.rejected", {
        operation,
        repo: input.repo.ref,
        status: response.status,
      });
      return undefined;
    }
    return schema.parse(response.body);
  };

  try {
    const comparison = await github(
      "github.compare.get",
      `${api}/compare/${refPath(input.base)}...${refPath(input.head)}`,
      compareSchema,
    );
    const headFiles = new Set(
      comparison?.files.map((file) => file.filename) ?? [],
    );
    if (headFiles.size === 0) return [];
    const overlapping = await pLimit(FILES_CONCURRENCY).map(
      candidates,
      async (change) => {
        // Files past the first 100 rarely decide an overlap.
        const files = await github(
          "github.pull.files",
          `${api}/pulls/${change.number}/files?per_page=100`,
          changedFilesSchema,
        );
        return files?.some((file) => headFiles.has(file.filename))
          ? change.number
          : undefined;
      },
    );
    return overlapping.filter((number) => number !== undefined);
  } catch (error) {
    ctx.log.warn("github.pull_request.overlap_check.failed", {
      error: error instanceof Error ? error.message : String(error),
      repo: input.repo.ref,
    });
    return [];
  }
}
