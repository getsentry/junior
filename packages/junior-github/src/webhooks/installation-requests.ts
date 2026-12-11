/**
 * GitHub requests that webhook handling makes with installation tokens.
 *
 * A webhook delivery has no Turn and no egress context, so these requests
 * call GitHub directly. Other plugin code must use host egress.
 */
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
import type { GitHubRead } from "../pull-request-review-again.js";
import { githubErrorMessage } from "../tool-support/github-api.js";
import { GITHUB_STACKS_API_VERSION } from "../tool-support/stack-pull-request.js";

/** Environment variable names for the GitHub App installation. */
export interface GitHubInstallationEnv {
  appIdEnv: string;
  installationIdEnv: string;
  privateKeyEnv: string;
  /** Saved GET responses, as in `installationResponses`. */
  responses?: GitHubResponses | undefined;
  /** Tokens to reuse, as in `reuseInstallationToken`. */
  tokens?: InstallationTokens | undefined;
}

/** Split `owner/name`, or throw an error that names the request. */
export function splitRepository(fullName: string, label: string) {
  const [owner, name, ...extra] = fullName.split("/");
  if (!owner || !name || extra.length > 0) {
    throw new Error(`GitHub ${label} received an invalid repository name`);
  }
  return { owner, name };
}

/** Return a reader for pages of a pull request's commits, with a read-only token. */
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

/** Read one pull request, with a read-only token. */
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

/**
 * Read when the installation's GraphQL rate limit resets, with the same
 * read-only token as the pull request reads. GitHub does not count this
 * read against the rate limit.
 */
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

/**
 * Return a reader of repository full names by repository id, with one
 * metadata-only token for every repository of the installation. The reader
 * returns undefined when GitHub does not find the repository.
 */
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

/** One issue or pull request, by its repository and number. */
export interface GitHubObjectRef {
  /** `pull_request` reads the pull request; `issue` reads either. */
  kind: "issue" | "pull_request";
  name: string;
  number: number;
  owner: string;
}

/** GitHub's id of one issue or pull request, and its current link. */
export interface GitHubObjectName {
  id: string;
  kind: "issue" | "pull_request";
  url: string;
}

const objectNameSchema = z.object({
  html_url: z.url(),
  id: z.number().int().positive(),
  // The issues API also returns pull requests, with this field set.
  pull_request: z.object({}).optional(),
});

/** Reads of the current names of issues, pull requests, and repositories. */
export interface GitHubObjectNameReader {
  /** The object's id and current link, or undefined when GitHub has none. */
  readObject(ref: GitHubObjectRef): Promise<GitHubObjectName | undefined>;
  /**
   * The current full name of a repository, by a name that it had, or
   * undefined when GitHub has none.
   */
  readRepositoryName(fullName: string): Promise<string | undefined>;
}

/**
 * Return reads of current names with one read-only token for every
 * repository of the installation. GitHub answers an old name of a renamed
 * repository with a redirect to its new place, which a read follows. A
 * read returns undefined when GitHub does not find the object, also when
 * the App cannot read it.
 */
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
      // GitHub answers 404 for a missing object or one that the App cannot
      // read, and 410 for a deleted issue.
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
      // A pull request's own id differs from its id in the issues API.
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

/** GitHub cannot reach a repository: it is gone, or the installation lost it. */
export class GitHubRepositoryUnreachableError extends Error {
  constructor(repositoryId: number) {
    super(`GitHub repository ${repositoryId} is not reachable`);
    this.name = "GitHubRepositoryUnreachableError";
  }
}

// GitHub answers a token request for a repository that the installation
// cannot reach with 422 and this message.
const UNREACHABLE_REPOSITORY_MESSAGE = /does not exist or is not accessible/i;

/**
 * Read the lifecycle of some pull requests of one repository in one GraphQL
 * query, with a read-only token. Each pull request has the alias `pr<index>`.
 * The repository is found by its id, because a rename changes its name.
 */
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

/**
 * Read one page of a repository's open pull requests by one author, with
 * their mergeability, through GraphQL search and a read-only token.
 */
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

/**
 * Read the merge state and check counts of pull requests by repository and
 * number, in one aliased query, with a read-only token.
 */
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

/**
 * Read the cards of pull requests by repository and number, in one aliased
 * query, with a read-only token.
 */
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

/** Read the merge conflict history of one pull request, with a read-only token. */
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

/**
 * Read the merge conflict histories of pull requests in one aliased query,
 * with a read-only token.
 */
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

/** Read the stacks that hold one pull request, with a read-only token. */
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

/** Ask people to review one pull request, with a pull request write token. */
export async function requestPullRequestReviewers(
  env: GitHubInstallationEnv,
  input: { number: number; repositoryFullName: string; reviewers: string[] },
): Promise<void> {
  const { owner, name } = splitRepository(
    input.repositoryFullName,
    "pull request review request",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "write" },
    repositories: [name],
  });
  await githubRequest(
    "https://api.github.com",
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${input.number}/requested_reviewers`,
    {
      body: { reviewers: input.reviewers },
      method: "POST",
      token: token.token,
    },
  );
}

/** Mark one draft pull request ready for review, by its node id. */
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

/**
 * Return a read-only GitHub reader for one repository, for the review-again
 * check: GraphQL for the pull request, and REST for the branch rules.
 */
export async function loadReviewAgainReader(
  env: GitHubInstallationEnv,
  repositoryFullName: string,
): Promise<GitHubRead> {
  const { name } = splitRepository(repositoryFullName, "review again");
  const token = await issueInstallationToken({
    ...env,
    permissions: {
      checks: "read",
      contents: "read",
      metadata: "read",
      pull_requests: "read",
    },
    repositories: [name],
  });
  return async (request) =>
    await githubRequest("https://api.github.com", request.path, {
      ...(request.body === undefined
        ? { responses: env.responses }
        : { body: request.body, method: "POST" }),
      token: token.token,
    });
}

/** Add the "reviewing" reaction to one pull request comment or review body. */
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
    // A review body has no REST reactions endpoint, so react to its node.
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
    // GraphQL reports errors with HTTP 200.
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

// Roles change rarely. A removed maintainer can keep their role this long.
const REPOSITORY_ROLE_TTL_MS = 10 * 60 * 1000;

/**
 * One user's access to a repository. `role` is GitHub's `role_name`, which
 * includes maintain, triage, and custom roles. `permission` is the base
 * role that it maps to: admin, write, read, or none.
 */
interface RepositoryPermission {
  permission: string;
  role: string;
}

/**
 * Read one user's access to a repository, with a metadata-only token.
 * GitHub returns "none" for accounts without access, such as most bots. It
 * is cached for ten minutes.
 */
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

/** Read one user's role on a repository, such as "maintain" or "none". */
export async function loadRepositoryRole(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  target: { login: string; repositoryFullName: string },
): Promise<string> {
  return (await loadRepositoryPermission(env, cache, target)).role;
}

/**
 * Whether one user can merge pull requests on a repository: their base role
 * is write or admin. Maintain and custom roles map to one of these.
 */
export async function loadRepositoryMergeAccess(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  target: { login: string; repositoryFullName: string },
): Promise<boolean> {
  const { permission } = await loadRepositoryPermission(env, cache, target);
  return permission === "admin" || permission === "write";
}
