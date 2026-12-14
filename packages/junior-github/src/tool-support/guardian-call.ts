import {
  PluginToolInputError,
  type GuardianContext,
  type GuardianResult,
} from "@sentry/junior-plugin-api";
import { repositoryAudience } from "../repository-audience.js";
import { parseRepo } from "./github-api.js";

export async function repositoryCall(
  repoInput: string,
  ctx: GuardianContext,
  number?: number,
): Promise<GuardianResult> {
  const suffix = number === undefined ? "" : `#${number}`;
  let repo: ReturnType<typeof parseRepo>;
  try {
    repo = parseRepo(repoInput);
  } catch (error) {
    if (error instanceof PluginToolInputError) {
      return { target: `${repoInput}${suffix}`, audience: "world" };
    }
    throw error;
  }
  return {
    target: `${repo.ref}${suffix}`,
    audience: await repositoryAudience(ctx, repo),
  };
}

export async function pullRequestCall(
  input: { repo: string; pull_request: number } & Record<string, unknown>,
  ctx: GuardianContext,
  ownFields: readonly string[],
): Promise<GuardianResult> {
  const result = await repositoryCall(input.repo, ctx, input.pull_request);
  const allowed = new Set(["repo", "pull_request", ...ownFields]);
  const ownOnly = Object.entries(input).every(
    ([field, value]) => value === undefined || allowed.has(field),
  );
  const repo = result.target.slice(0, -`#${input.pull_request}`.length);
  if (
    !repo ||
    !ownOnly ||
    !(await isOwnPullRequest(repo, input.pull_request, ctx))
  ) {
    return result;
  }
  return {
    ...result,
    decision: "allow",
    reason: "own-pr",
  };
}

async function isOwnPullRequest(
  repo: string,
  number: number,
  ctx: GuardianContext,
): Promise<boolean> {
  const conversationIds = await ctx.threadIds();
  if (conversationIds.length === 0) return false;
  const changes = await ctx.codeChanges.list({
    threadIds: conversationIds,
    repository: { name: repo, numbers: [number] },
  });
  return changes.length > 0;
}

export async function createPullRequestCall(
  input: {
    repo: string;
    head: string;
    assignees?: string[] | undefined;
    reviewers?: string[] | undefined;
  },
  ctx: GuardianContext,
): Promise<GuardianResult> {
  const result = await repositoryCall(input.repo, ctx);
  if (input.assignees?.length || input.reviewers?.length) return result;
  const [owner, branch] = input.head.includes(":")
    ? input.head.split(":", 2)
    : [undefined, input.head];
  const repoOwner = result.target.split("/")[0];
  if (!branch || (owner && owner.toLowerCase() !== repoOwner?.toLowerCase())) {
    return result;
  }
  return { ...result, decision: "allow", reason: "own-pr-create" };
}
