import type { ToolRegistrationHookContext } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { githubApi, repoPath } from "./github-api.js";

const MAX_STACK_DEPTH = 10;

export const GITHUB_STACKS_API_VERSION = "2026-03-10";

export const stackTargetSchema = z.object({
  number: z.number().int().positive(),
  head: z.object({
    ref: z.string().min(1),
    repo: z.object({ full_name: z.string().min(1) }).nullable(),
  }),
  base: z.object({
    ref: z.string().min(1),
    repo: z.object({
      default_branch: z.string().min(1),
      full_name: z.string().min(1),
    }),
  }),
});
export type GitHubStackTarget = z.infer<typeof stackTargetSchema>;

const openPullRequestsSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    base: z.object({ ref: z.string().min(1) }),
  }),
);

export const stackSchema = z.object({
  number: z.number().int().positive(),
  pull_requests: z.array(z.object({ number: z.number().int().positive() })),
});
type GitHubStack = z.infer<typeof stackSchema>;

export interface GitHubPullRequestStack {
  number: number;
  pull_requests: number[];
}

export async function stackGitHubPullRequest(
  ctx: ToolRegistrationHookContext,
  target: GitHubStackTarget,
): Promise<GitHubPullRequestStack | undefined> {
  const repo = target.base.repo.full_name;
  const trunk = target.base.repo.default_branch;
  if (
    target.base.ref === trunk ||
    target.head.ref === trunk ||
    target.head.repo?.full_name !== repo
  ) {
    return undefined;
  }
  const [owner, name] = repo.split("/");
  const api = repoPath({ owner: owner!, name: name! });
  const github = async <T>(
    operation: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T | undefined> => {
    const response = await githubApi(ctx.egress, {
      apiVersion: GITHUB_STACKS_API_VERSION,
      operation,
      path,
      ...(body === undefined ? undefined : { method: "POST", body }),
    });
    if (!response.ok) {
      ctx.log.warn("github.pull_request.stack_after_create.rejected", {
        number: target.number,
        operation,
        repo,
        status: response.status,
      });
      return undefined;
    }
    return schema.parse(response.body);
  };
  const result = (stack: GitHubStack): GitHubPullRequestStack => ({
    number: stack.number,
    pull_requests: stack.pull_requests.map((pullRequest) => pullRequest.number),
  });

  try {
    const chain = [target.number];
    let branch = target.base.ref;
    for (
      let depth = 0;
      depth < MAX_STACK_DEPTH && branch !== trunk;
      depth += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- Each step walks down from the parent that the step before found.
      const parents = await github(
        "github.pull.list",
        `${api}/pulls?state=open&per_page=2&head=${encodeURIComponent(`${owner}:${branch}`)}`,
        openPullRequestsSchema,
      );
      if (!parents) return undefined;
      if (parents.length !== 1) break;
      const parent = parents[0]!;
      if (chain.includes(parent.number)) return undefined;
      // oxlint-disable-next-line no-await-in-loop -- Each step walks down from the parent that the step before found.
      const stacks = await github(
        "github.stack.read",
        `${api}/stacks?pull_request=${parent.number}`,
        z.array(stackSchema),
      );
      if (!stacks) return undefined;
      const stack = stacks[0];
      if (stack) {
        if (stack.pull_requests.at(-1)?.number !== parent.number) {
          return undefined;
        }
        // oxlint-disable-next-line no-await-in-loop -- Each step walks down from the parent that the step before found.
        const added = await github(
          "github.stack.add",
          `${api}/stacks/${stack.number}/add`,
          stackSchema,
          { pull_requests: chain },
        );
        return added && result(added);
      }
      chain.unshift(parent.number);
      branch = parent.base.ref;
    }
    if (chain.length < 2) return undefined;
    const created = await github(
      "github.stack.create",
      `${api}/stacks`,
      stackSchema,
      { pull_requests: chain },
    );
    return created && result(created);
  } catch (error) {
    ctx.log.warn("github.pull_request.stack_after_create.failed", {
      error: error instanceof Error ? error.message : String(error),
      number: target.number,
      repo,
    });
    return undefined;
  }
}
