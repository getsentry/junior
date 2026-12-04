import {
  PluginToolInputError,
  type GuardianContext,
  type GuardianResult,
} from "@sentry/junior-plugin-api";
import { repositoryAudience } from "../repository-audience.js";
import { parseRepo } from "./github-api.js";

/**
 * What a call on one repository, or on one issue or pull request in it,
 * touches, for Guardian. The audience is the repository's visibility.
 */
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
    // The tool call itself reports a malformed repository.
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

/**
 * What a call on one pull request touches, for Guardian. The call gets
 * `allow` only when it sets nothing but the fields in `ownFields`, the
 * upkeep of Junior's own PR such as its text or carrying it to review, on a
 * pull request that this work created, as core's code-change records say.
 * Any other field, such as closing it or a new base, changes what it is.
 */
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
  // An empty repository has nothing to look up; the tool call reports it.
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
  const conversationIds = await ctx.conversationIds();
  if (conversationIds.length === 0) return false;
  const changes = await ctx.codeChanges.list({
    conversationIds,
    repository: { name: repo, numbers: [number] },
  });
  return changes.length > 0;
}

/**
 * What a new pull request touches, for Guardian. A pull request from a
 * branch of the same repository gets `allow` as Junior's own work: it only
 * proposes code that is already in that repository, and Guardian still
 * checks its text for exposed data. A head in another owner's fork does
 * not, and neither do named assignees or reviewers, who get pinged.
 */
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
