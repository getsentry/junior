import type {
  GuardianFactsContext,
  PluginGuardianCall,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import { readCheckouts } from "./checkouts.js";
import { repositoryAudience } from "./repository-audience.js";
import { githubApi, parseRepo, repoPath } from "./tool-support/github-api.js";

const MAX_PULL_REQUESTS = 10;
const MAX_REPOSITORIES = 30;
const READ_CONCURRENCY = 4;
const BRANCH_TTL_MS = 10 * 60 * 1000;
const BRANCH_NAME = /^[\w./-]{1,100}$/;

const pullRequestSchema = z.object({ head: z.object({ ref: z.string() }) });

type Repository = ReturnType<typeof parseRepo>;

async function headBranch(
  ctx: GuardianFactsContext,
  repo: Repository,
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

function repository(name: string): Repository | undefined {
  try {
    return parseRepo(name);
  } catch {
    return undefined;
  }
}

function ownPullRequestLine(
  ref: string,
  number: number,
  branch: string | undefined,
): string {
  return branch
    ? `The agent's open pull request ${ref}#${number} in this work has work branch ${branch}.`
    : `The agent's open pull request ${ref}#${number} is in this work.`;
}

const pullRequestInputSchema = z.object({
  repo: z.string(),
  pull_request: z.number().int().positive(),
});

async function pullRequestCallContext(
  ctx: GuardianFactsContext,
  { input }: PluginGuardianCall,
  threadIds: string[],
): Promise<string[]> {
  const parsed = pullRequestInputSchema.safeParse(input);
  const repo = parsed.success ? repository(parsed.data.repo) : undefined;
  if (!parsed.success || !repo || threadIds.length === 0) return [];
  const number = parsed.data.pull_request;
  const changes = await ctx.codeChanges.list({
    threadIds,
    state: "open",
    repository: { name: repo.ref, numbers: [number] },
  });
  if (changes.length === 0) return [];
  return [
    ownPullRequestLine(repo.ref, number, await headBranch(ctx, repo, number)),
  ];
}

function mayReachOutsiders({ tool, audience }: PluginGuardianCall): boolean {
  return audience !== "internal" || tool.startsWith("mcp__");
}

async function repositoryLines(
  ctx: GuardianFactsContext,
  call: PluginGuardianCall,
  threadIds: string[],
  ownPullRequestRepos: readonly Repository[],
): Promise<string[]> {
  if (!mayReachOutsiders(call)) return [];
  const [[own = [], ...relatives], workspaceRepos] = await Promise.all([
    readCheckouts(ctx.cache, threadIds),
    ctx.workspaceRepos(),
  ]);
  const inWorkspace = workspaceRepos
    .filter((entry) => entry.provider === "github")
    .map((entry) => entry.repo);
  const repos = new Map<string, Repository>();
  for (const repo of [
    ...[...own, ...inWorkspace].map(repository),
    ...ownPullRequestRepos,
    ...relatives.flat().map(repository),
  ]) {
    if (repo && repos.size < MAX_REPOSITORIES) {
      repos.set(repo.ref.toLowerCase(), repo);
    }
  }
  const lines = await pLimit(READ_CONCURRENCY).map(
    [...repos.values()],
    async (repo) => {
      const audience = await repositoryAudience(ctx, repo);
      return audience
        ? [`Repository ${repo.ref} has audience ${audience}.`]
        : [];
    },
  );
  return lines.flat();
}

export async function githubGuardianContext(
  call: PluginGuardianCall | undefined,
  ctx: GuardianFactsContext,
): Promise<string[]> {
  if (!call) return [];
  const threadIds = await ctx.threadIds();
  if (call.tool.startsWith("github_")) {
    const [pullLines, repoLines] = await Promise.all([
      pullRequestCallContext(ctx, call, threadIds),
      repositoryLines(ctx, call, threadIds, []),
    ]);
    return [...pullLines, ...repoLines];
  }
  const changes =
    threadIds.length > 0
      ? await ctx.codeChanges.list({ threadIds, state: "open" })
      : [];
  const pulls = changes.slice(-MAX_PULL_REQUESTS).flatMap((change) => {
    const repo = repository(change.repository.name);
    return repo ? [{ repo, number: change.number }] : [];
  });
  const [pullLines, repoLines] = await Promise.all([
    pLimit(READ_CONCURRENCY).map(pulls, async ({ repo, number }) =>
      ownPullRequestLine(
        repo.ref,
        number,
        call.tool === "bash" ? await headBranch(ctx, repo, number) : undefined,
      ),
    ),
    repositoryLines(
      ctx,
      call,
      threadIds,
      pulls.map(({ repo }) => repo),
    ),
  ]);
  return [...pullLines, ...repoLines];
}
