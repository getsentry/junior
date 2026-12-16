import {
  graphqlReactionContent,
  pullRequestCommentReactionsPath,
  pullRequestFeedbackReactionContent,
  pullRequestReviewPath,
} from "../pull-request-feedback.js";
import {
  CACHE_LOAD_TIMEOUT_MS,
  type PluginCache,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  GitHubRequestError,
  githubRequest,
  issueInstallationToken,
} from "../credential-support.js";
import type { GitHubResponses } from "../installation-http-cache.js";
import { githubGraphqlRequest } from "./graphql-request.js";
import type { InstallationTokens } from "../installation-tokens.js";
import {
  ADD_REVIEW_REACTION,
  MARK_PULL_REQUEST_READY_FOR_REVIEW,
  OPEN_PULL_REQUEST_MERGEABILITY,
  PULL_REQUEST_CONFLICT_HISTORY,
  pullRequestCards,
  pullRequestConflictHistories,
  pullRequestHeadFacts,
  pullRequestLifecycles,
} from "../graphql-documents.js";
import {
  type PullRequestRef,
  pullRequestVariables,
} from "../pull-request-graphql.js";
import {
  BRANCH_RULES_OPERATION,
  type GitHubRead,
} from "../pull-request-review-again.js";
import { githubErrorMessage } from "../tool-support/github-api.js";
import { GITHUB_STACKS_API_VERSION } from "../tool-support/stack-pull-request.js";

export interface GitHubInstallationEnv {
  appIdEnv: string;
  installationIdEnv: string;
  privateKeyEnv: string;
  responses?: GitHubResponses | undefined;
  tokens?: InstallationTokens | undefined;
}

export function splitRepository(fullName: string, label: string) {
  const [owner, name, ...extra] = fullName.split("/");
  if (!owner || !name || extra.length > 0) {
    throw new Error(`GitHub ${label} received an invalid repository name`);
  }
  return { owner, name };
}

export async function loadPullRequestCommitPages(
  env: GitHubInstallationEnv,
  pullRequest: { number: number; repositoryFullName: string },
): Promise<(page: number, perPage: number) => Promise<unknown>> {
  const { owner, name } = splitRepository(
    pullRequest.repositoryFullName,
    "pull request commits",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  return async (page, perPage) =>
    await githubRequest(
      "https://api.github.com",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${pullRequest.number}/commits?per_page=${perPage}&page=${page}`,
      { responses: env.responses, token: token.token },
    );
}

export async function loadPullRequest(
  env: GitHubInstallationEnv,
  pullRequest: { number: number; repositoryFullName: string },
): Promise<unknown> {
  const { owner, name } = splitRepository(
    pullRequest.repositoryFullName,
    "pull request",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  return await githubRequest(
    "https://api.github.com",
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${pullRequest.number}`,
    { responses: env.responses, token: token.token },
  );
}

const rateLimitSchema = z.object({
  resources: z.object({ graphql: z.object({ reset: z.number().int() }) }),
});

export async function loadGraphqlRateLimitReset(
  env: GitHubInstallationEnv,
  repositoryFullName: string,
): Promise<Date> {
  const { name } = splitRepository(repositoryFullName, "rate limit");
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  const response = rateLimitSchema.parse(
    await githubRequest("https://api.github.com", "/rate_limit", {
      token: token.token,
    }),
  );
  return new Date(response.resources.graphql.reset * 1000);
}

export async function loadRepositoryFullNames(
  env: GitHubInstallationEnv,
): Promise<(repositoryId: string) => Promise<string | undefined>> {
  const token = await issueInstallationToken({
    ...env,
    permissions: { metadata: "read" },
  });
  return async (repositoryId) => {
    try {
      return z
        .object({ full_name: z.string().min(1) })
        .parse(
          await githubRequest(
            "https://api.github.com",
            `/repositories/${encodeURIComponent(repositoryId)}`,
            { token: token.token },
          ),
        ).full_name;
    } catch (error) {
      if (error instanceof GitHubRequestError && error.status === 404) {
        return undefined;
      }
      throw error;
    }
  };
}

export interface GitHubObjectRef {
  kind: "issue" | "pull_request";
  name: string;
  number: number;
  owner: string;
}

export interface GitHubObjectName {
  id: string;
  kind: "issue" | "pull_request";
  url: string;
}

const objectNameSchema = z.object({
  html_url: z.url(),
  id: z.number().int().positive(),
  pull_request: z.object({}).optional(),
});

export interface GitHubObjectNameReader {
  readObject(ref: GitHubObjectRef): Promise<GitHubObjectName | undefined>;
  readRepositoryName(fullName: string): Promise<string | undefined>;
}

export async function loadGitHubObjectNames(
  env: GitHubInstallationEnv,
): Promise<GitHubObjectNameReader> {
  const token = await issueInstallationToken({
    ...env,
    permissions: { issues: "read", metadata: "read", pull_requests: "read" },
  });
  const read = async <T>(path: string, schema: z.ZodType<T>) => {
    try {
      return schema.parse(
        await githubRequest("https://api.github.com", path, {
          token: token.token,
        }),
      );
    } catch (error) {
      if (
        error instanceof GitHubRequestError &&
        (error.status === 404 || error.status === 410)
      ) {
        return undefined;
      }
      throw error;
    }
  };
  const readOf = async (collection: "issues" | "pulls", ref: GitHubObjectRef) =>
    await read(
      `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}/${collection}/${ref.number}`,
      objectNameSchema,
    );
  return {
    async readObject(ref) {
      if (ref.kind === "issue") {
        const issue = await readOf("issues", ref);
        if (!issue) return undefined;
        if (!issue.pull_request) {
          return { id: String(issue.id), kind: "issue", url: issue.html_url };
        }
      }
      const pull = await readOf("pulls", ref);
      return (
        pull && {
          id: String(pull.id),
          kind: "pull_request",
          url: pull.html_url,
        }
      );
    },
    async readRepositoryName(fullName) {
      const { owner, name } = splitRepository(fullName, "repository name");
      const repository = await read(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
        z.object({ full_name: z.string().min(1) }),
      );
      return repository?.full_name;
    },
  };
}

export class GitHubRepositoryUnreachableError extends Error {
  constructor(repositoryId: number) {
    super(`GitHub repository ${repositoryId} is not reachable`);
    this.name = "GitHubRepositoryUnreachableError";
  }
}

const UNREACHABLE_REPOSITORY_MESSAGE = /does not exist or is not accessible/i;

export async function loadPullRequestLifecycles(
  env: GitHubInstallationEnv,
  input: { numbers: number[]; repositoryId: number },
): Promise<unknown> {
  let token: { token: string };
  try {
    token = await issueInstallationToken({
      ...env,
      permissions: { pull_requests: "read" },
      repositoryIds: [input.repositoryId],
    });
  } catch (error) {
    if (
      error instanceof GitHubRequestError &&
      error.status === 422 &&
      UNREACHABLE_REPOSITORY_MESSAGE.test(error.message)
    ) {
      throw new GitHubRepositoryUnreachableError(input.repositoryId);
    }
    throw error;
  }
  const repository = z
    .object({ full_name: z.string().min(1) })
    .parse(
      await githubRequest(
        "https://api.github.com",
        `/repositories/${input.repositoryId}`,
        { token: token.token },
      ),
    );
  const { owner, name } = splitRepository(
    repository.full_name,
    "pull request lifecycle",
  );
  return await githubGraphqlRequest({
    body: {
      ...pullRequestLifecycles(input.numbers.length),
      variables: {
        name,
        owner,
        ...Object.fromEntries(
          input.numbers.map((number, index) => [`n${index}`, number]),
        ),
      },
    },
    token: token.token,
  });
}

export async function searchOpenPullRequestMergeability(
  env: GitHubInstallationEnv,
  input: {
    after?: string | undefined;
    author: string;
    repositoryFullName: string;
  },
): Promise<unknown> {
  const { name } = splitRepository(
    input.repositoryFullName,
    "pull request mergeability",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  return await githubGraphqlRequest({
    body: {
      ...OPEN_PULL_REQUEST_MERGEABILITY,
      variables: {
        after: input.after ?? null,
        query: `repo:${input.repositoryFullName} is:pr is:open author:${input.author}`,
      },
    },
    token: token.token,
  });
}

export async function loadPullRequestHeadFacts(
  env: GitHubInstallationEnv,
  refs: PullRequestRef[],
): Promise<unknown> {
  const token = await issueInstallationToken({
    ...env,
    permissions: { checks: "read", pull_requests: "read" },
  });
  return await githubGraphqlRequest({
    body: {
      ...pullRequestHeadFacts(refs.length),
      variables: pullRequestVariables(refs),
    },
    token: token.token,
  });
}

export async function loadPullRequestCards(
  env: GitHubInstallationEnv,
  refs: PullRequestRef[],
): Promise<unknown> {
  const token = await issueInstallationToken({
    ...env,
    permissions: { checks: "read", pull_requests: "read" },
  });
  return await githubGraphqlRequest({
    body: {
      ...pullRequestCards(refs.length),
      variables: pullRequestVariables(refs),
    },
    token: token.token,
  });
}

export async function loadPullRequestConflictHistory(
  env: GitHubInstallationEnv,
  pullRequest: { number: number; repositoryFullName: string },
): Promise<unknown> {
  const { owner, name } = splitRepository(
    pullRequest.repositoryFullName,
    "pull request conflict history",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  return await githubGraphqlRequest({
    body: {
      ...PULL_REQUEST_CONFLICT_HISTORY,
      variables: { name, number: pullRequest.number, owner },
    },
    token: token.token,
  });
}

export async function loadPullRequestConflictHistories(
  env: GitHubInstallationEnv,
  pullRequests: Array<{ number: number; repositoryFullName: string }>,
): Promise<unknown> {
  const refs = pullRequests.map((pullRequest) => ({
    ...splitRepository(
      pullRequest.repositoryFullName,
      "pull request conflict history",
    ),
    number: pullRequest.number,
  }));
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [...new Set(refs.map((ref) => ref.name))],
  });
  return await githubGraphqlRequest({
    body: {
      ...pullRequestConflictHistories(refs.length),
      variables: pullRequestVariables(refs),
    },
    token: token.token,
  });
}

export async function loadPullRequestStacks(
  env: GitHubInstallationEnv,
  pullRequest: { number: number; repositoryFullName: string },
): Promise<unknown> {
  const { owner, name } = splitRepository(
    pullRequest.repositoryFullName,
    "pull request stacks",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  return await githubRequest(
    "https://api.github.com",
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/stacks?pull_request=${pullRequest.number}`,
    {
      apiVersion: GITHUB_STACKS_API_VERSION,
      responses: env.responses,
      token: token.token,
    },
  );
}

const requestedReviewersSchema = z.object({
  requested_reviewers: z.array(z.object({ login: z.string() })),
  updated_at: z.string(),
});

export async function requestPullRequestReviewers(
  env: GitHubInstallationEnv,
  input: { number: number; repositoryFullName: string; reviewers: string[] },
): Promise<{ requestedReviewers: string[]; updatedAt: string }> {
  const { owner, name } = splitRepository(
    input.repositoryFullName,
    "pull request review request",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "write" },
    repositories: [name],
  });
  const response = requestedReviewersSchema.parse(
    await githubRequest(
      "https://api.github.com",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${input.number}/requested_reviewers`,
      {
        body: { reviewers: input.reviewers },
        method: "POST",
        token: token.token,
      },
    ),
  );
  return {
    requestedReviewers: response.requested_reviewers.map((user) => user.login),
    updatedAt: response.updated_at,
  };
}

export async function markPullRequestReady(
  env: GitHubInstallationEnv,
  input: { id: string; repositoryFullName: string },
): Promise<void> {
  const { name } = splitRepository(input.repositoryFullName, "mark ready");
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "write" },
    repositories: [name],
  });
  await githubGraphqlRequest({
    body: {
      ...MARK_PULL_REQUEST_READY_FOR_REVIEW,
      variables: { id: input.id },
    },
    token: token.token,
  });
}

export const PULL_REQUEST_READ_PERMISSIONS = {
  checks: "read",
  contents: "read",
  metadata: "read",
  pull_requests: "read",
} as const;

const BRANCH_RULES_TTL_MS = 5 * 60 * 1000;

export async function loadReviewAgainReader(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  repositoryFullName: string,
): Promise<GitHubRead> {
  const { name } = splitRepository(repositoryFullName, "review again");
  const token = await issueInstallationToken({
    ...env,
    permissions: PULL_REQUEST_READ_PERMISSIONS,
    repositories: [name],
  });
  const get = async (path: string, signal?: AbortSignal) =>
    await githubRequest("https://api.github.com", path, {
      responses: env.responses,
      ...(signal ? { signal } : undefined),
      token: token.token,
    });
  return async (request) => {
    if (request.body !== undefined) {
      return await githubRequest("https://api.github.com", request.path, {
        body: request.body,
        method: "POST",
        token: token.token,
      });
    }
    if (request.operation !== BRANCH_RULES_OPERATION) {
      return await get(request.path);
    }
    return await cache.getOrLoad<unknown>(
      `branch-rules:${request.path}`.toLowerCase(),
      async () => ({
        value: await get(
          request.path,
          AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
        ),
        ttlMs: BRANCH_RULES_TTL_MS,
      }),
    );
  };
}

export async function markPullRequestFeedbackReviewing(
  env: GitHubInstallationEnv,
  target: {
    commentId: number;
    commentKind: "conversation" | "review" | "review_body";
    pullRequest: number;
    repo: string;
  },
): Promise<void> {
  const { owner, name } = splitRepository(target.repo, "pull request feedback");
  const token = await issueInstallationToken({
    ...env,
    repositories: [name],
  });
  const content = pullRequestFeedbackReactionContent("reviewing");
  if (target.commentKind === "review_body") {
    const review = z.object({ node_id: z.string().min(1) }).parse(
      await githubRequest(
        "https://api.github.com",
        pullRequestReviewPath({
          owner,
          name,
          pullRequest: target.pullRequest,
          reviewId: target.commentId,
        }),
        { token: token.token },
      ),
    );
    const result = z.object({ errors: z.array(z.unknown()).optional() }).parse(
      await githubRequest("https://api.github.com", "/graphql", {
        body: {
          ...ADD_REVIEW_REACTION,
          variables: {
            content: graphqlReactionContent(content),
            subjectId: review.node_id,
          },
        },
        method: "POST",
        token: token.token,
      }),
    );
    if (result.errors?.length) {
      throw new Error(
        `GitHub review reaction failed: ${githubErrorMessage(result)}`,
      );
    }
    return;
  }
  await githubRequest(
    "https://api.github.com",
    pullRequestCommentReactionsPath({
      owner,
      name,
      commentKind: target.commentKind,
      commentId: target.commentId,
    }),
    {
      body: { content },
      method: "POST",
      token: token.token,
    },
  );
}

const repositoryPermissionSchema = z.object({
  permission: z.string().min(1),
  role_name: z.string().optional(),
});

const REPOSITORY_ROLE_TTL_MS = 10 * 60 * 1000;

interface RepositoryPermission {
  permission: string;
  role: string;
}

async function loadRepositoryPermission(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  target: { login: string; repositoryFullName: string },
): Promise<RepositoryPermission> {
  const { owner, name } = splitRepository(
    target.repositoryFullName,
    "repository role",
  );
  return await cache.getOrLoad<RepositoryPermission>(
    `repository-permission:${owner}/${name}:${target.login}`.toLowerCase(),
    async () => {
      const signal = AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS);
      const token = await issueInstallationToken({
        ...env,
        permissions: { metadata: "read" },
        repositories: [name],
        signal,
      });
      const response = repositoryPermissionSchema.parse(
        await githubRequest(
          "https://api.github.com",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators/${encodeURIComponent(target.login)}/permission`,
          { responses: env.responses, signal, token: token.token },
        ),
      );
      return {
        value: {
          permission: response.permission,
          role: response.role_name?.trim() || response.permission,
        },
        ttlMs: REPOSITORY_ROLE_TTL_MS,
      };
    },
  );
}

export async function loadRepositoryRole(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  target: { login: string; repositoryFullName: string },
): Promise<string> {
  return (await loadRepositoryPermission(env, cache, target)).role;
}

export async function loadRepositoryMergeAccess(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  target: { login: string; repositoryFullName: string },
): Promise<boolean> {
  const { permission } = await loadRepositoryPermission(env, cache, target);
  return permission === "admin" || permission === "write";
}
