/**
 * What the GitHub plugin tells Guardian about a call: the agent's open pull
 * requests in this work, and for a shell command their work branches and the
 * audience of each repository in the Workspace or in them. A GitHub call gets
 * only the line of its own pull request. Each line comes from code-change
 * records, the Workspace record, and GitHub reads.
 */
import type {
  GuardianFactsContext,
  PluginGuardianCall,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import { repositoryAudience } from "./repository-audience.js";
import { githubApi, parseRepo, repoPath } from "./tool-support/github-api.js";

const MAX_PULL_REQUESTS = 10;
const MAX_REPOSITORIES = 10;
const READ_CONCURRENCY = 4;
// A branch of an open pull request rarely changes.
const BRANCH_TTL_MS = 10 * 60 * 1000;
// Only a plain branch name goes into a line.
const BRANCH_NAME = /^[\w./-]{1,100}$/;

const pullRequestSchema = z.object({ head: z.object({ ref: z.string() }) });

async function headBranch(
  ctx: GuardianFactsContext,
  repo: { name: string; owner: string; ref: string },
  number: number,
): Promise<string | undefined> {
  try {
    const branch = await ctx.cache.getOrLoad(
      `pull-request-head:${repo.ref}#${number}`.toLowerCase(),
      async () => {
        const response = await githubApi(ctx.egress, {
          operation: "github.pull_request.get",
          path: `${repoPath(repo)}/pulls/${number}`,
        });
        // A failed read is not an answer, so it is not cached.
        if (!response.ok) {
          throw new Error(
            `GitHub pull request read failed with HTTP ${response.status}`,
          );
        }
        return {
          value: pullRequestSchema.parse(response.body).head.ref,
          ttlMs: BRANCH_TTL_MS,
        };
      },
    );
    return BRANCH_NAME.test(branch) ? branch : undefined;
  } catch {
    return undefined;
  }
}

function repository(name: string) {
  try {
    return parseRepo(name);
  } catch {
    return undefined;
  }
}

const pullRequestInputSchema = z.object({
  repo: z.string(),
  pull_request: z.number().int().positive(),
});

/**
 * The own-work line of a GitHub call on one pull request: what core's
 * code-change records say when this work created it.
 */
async function pullRequestCallContext(
  input: Record<string, unknown>,
  ctx: GuardianFactsContext,
): Promise<string[]> {
  const parsed = pullRequestInputSchema.safeParse(input);
  const repo = parsed.success ? repository(parsed.data.repo) : undefined;
  if (!parsed.success || !repo) return [];
  const conversationIds = await ctx.conversationIds();
  if (conversationIds.length === 0) return [];
  const number = parsed.data.pull_request;
  const changes = await ctx.codeChanges.list({
    conversationIds,
    state: "open",
    repository: { name: repo.ref, numbers: [number] },
  });
  if (changes.length === 0) return [];
  return [
    ownPullRequestLine(repo, number, await headBranch(ctx, repo, number)),
  ];
}

/** The agent's open pull requests in this work, newest last. */
async function ownPullRequests(ctx: GuardianFactsContext) {
  const conversationIds = await ctx.conversationIds();
  if (conversationIds.length === 0) return [];
  const changes = await ctx.codeChanges.list({
    conversationIds,
    state: "open",
  });
  return changes.slice(-MAX_PULL_REQUESTS).flatMap((change) => {
    const repo = repository(change.repository.name);
    return repo ? [{ repo, number: change.number }] : [];
  });
}

/** The own-work line of one pull request, with its work branch when known. */
function ownPullRequestLine(
  repo: { ref: string },
  number: number,
  branch?: string,
): string {
  return branch
    ? `The agent's open pull request ${repo.ref}#${number} in this work has work branch ${branch}.`
    : `The agent's open pull request ${repo.ref}#${number} is in this work.`;
}

/**
 * The `guardian.context` hook of the GitHub plugin. A call of another tool,
 * such as a hand-off to an agent, gets the own-work lines with no GitHub
 * read, so a brief that names one of those pull requests says whose it is.
 */
export async function githubGuardianContext(
  call: PluginGuardianCall | undefined,
  ctx: GuardianFactsContext,
): Promise<string[]> {
  if (!call) return [];
  if (call.tool.startsWith("github_")) {
    return await pullRequestCallContext(call.input, ctx);
  }
  if (call.tool !== "bash") {
    return (await ownPullRequests(ctx)).map(({ repo, number }) =>
      ownPullRequestLine(repo, number),
    );
  }
  const [pulls, workspaceRepos] = await Promise.all([
    ownPullRequests(ctx),
    ctx.workspaceRepos(),
  ]);
  const repos = new Map<string, NonNullable<ReturnType<typeof repository>>>();
  for (const repo of [
    ...workspaceRepos
      .filter((entry) => entry.provider === "github")
      .map((entry) => repository(entry.repo)),
    ...pulls.map((pull) => pull.repo),
  ]) {
    if (repo && repos.size < MAX_REPOSITORIES) {
      repos.set(repo.ref.toLowerCase(), repo);
    }
  }
  const limit = pLimit(READ_CONCURRENCY);
  const [pullLines, repoLines] = await Promise.all([
    limit.map(pulls, async ({ repo, number }) =>
      ownPullRequestLine(repo, number, await headBranch(ctx, repo, number)),
    ),
    limit.map(
      [...repos.values()],
      async (repo) =>
        `Repository ${repo.ref} has audience ${await repositoryAudience(ctx, repo)}.`,
    ),
  ]);
  return [...pullLines, ...repoLines];
}
