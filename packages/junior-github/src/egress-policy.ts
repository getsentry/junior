import {
  EgressPolicyDenied,
  enforceEgressPolicy,
  type EgressHookContext,
  type EgressResponseHookContext,
  type PluginGrantAccess,
  type PluginGraphqlOperation,
  type PluginGraphqlRequest,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { assertGitHubSandboxGraphqlBudgetLeft } from "./graphql-budget.js";
import { assertGitHubPullRequestApprovalDenied } from "./pull-request-review-policy.js";
import { assertGitHubPushAllowed } from "./receive-pack-policy.js";
import type { GitHubInstallationEnv } from "./webhooks/installation-requests.js";
import {
  CREATE_TOOL_ROUTING_GUIDANCE,
  GITHUB_GRAPHQL_RESPONSE_BODY_LIMIT_BYTES,
  HTTP_READ_METHODS,
  USER_WRITE_REQUIREMENTS,
  githubMessageSchema,
  githubRepositoryFromUrl,
  type GitHubGrant,
  type GitHubGrantName,
  type GitHubRepository,
  type GitHubGrantReason,
} from "./credential-support.js";

function githubSmartHttpAccess(
  upstreamUrl: URL,
): PluginGrantAccess | undefined {
  const pathname = upstreamUrl.pathname.toLowerCase();
  const service = upstreamUrl.searchParams.get("service")?.toLowerCase();
  const isSmartHttpPath =
    pathname.endsWith("/info/refs") ||
    pathname.endsWith("/git-receive-pack") ||
    pathname.endsWith("/git-upload-pack");
  if (!isSmartHttpPath) {
    return undefined;
  }
  if (
    pathname.endsWith("/git-receive-pack") ||
    service === "git-receive-pack"
  ) {
    return "write";
  }
  if (pathname.endsWith("/git-upload-pack") || service === "git-upload-pack") {
    return "read";
  }
  return undefined;
}

export function isGitHubGraphqlUrl(upstreamUrl: URL): boolean {
  return (
    upstreamUrl.hostname.toLowerCase() === "api.github.com" &&
    upstreamUrl.pathname.toLowerCase().endsWith("/graphql")
  );
}

function isGitHubApiUrl(upstreamUrl: URL): boolean {
  return upstreamUrl.hostname.toLowerCase() === "api.github.com";
}

function isGitHubAssetUploadRequest(method: string, upstreamUrl: URL): boolean {
  return (
    method === "POST" &&
    upstreamUrl.hostname.toLowerCase() === "uploads.github.com" &&
    upstreamUrl.pathname === "/user-attachments/assets"
  );
}

function githubUserReadReason(
  method: string,
  upstreamUrl: URL,
): GitHubGrantReason | undefined {
  if (method !== "GET" || !isGitHubApiUrl(upstreamUrl)) {
    return undefined;
  }
  return upstreamUrl.pathname.toLowerCase() === "/user"
    ? "github.user-read"
    : undefined;
}

function githubGraphqlOperation(
  graphql: PluginGraphqlRequest | undefined,
): PluginGraphqlOperation | undefined {
  return graphql?.kind === "operation" ? graphql.operation : undefined;
}

function githubGraphqlAccess(
  method: string,
  upstreamUrl: URL,
  graphql: PluginGraphqlRequest | undefined,
): PluginGrantAccess | undefined {
  if (!isGitHubGraphqlUrl(upstreamUrl)) {
    return undefined;
  }
  if (HTTP_READ_METHODS.has(method)) {
    return "read";
  }
  return githubGraphqlOperation(graphql)?.type === "query" ? "read" : "write";
}

const githubGraphqlErrorsSchema = z.object({ errors: z.array(z.unknown()) });
const githubGraphqlErrorSchema = z.object({
  message: z.string(),
  type: z.unknown().optional(),
});

function githubGraphqlPermissionDeniedMessage(
  bodyText: string,
): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return undefined;
  }
  const body = githubGraphqlErrorsSchema.safeParse(parsed);
  if (!body.success) {
    return undefined;
  }
  for (const entry of body.data.errors) {
    const error = githubGraphqlErrorSchema.safeParse(entry);
    if (!error.success) {
      continue;
    }
    const message = error.data.message;
    if (
      error.data.type === "NOT_FOUND" &&
      /\bCould not resolve to a Repository with the name\b/.test(message)
    ) {
      return `GitHub GraphQL could not access the repository: ${message}`;
    }
    if (/\bResource not accessible by integration\b/.test(message)) {
      return `GitHub GraphQL denied access: ${message}`;
    }
  }
  return undefined;
}

function shouldInspectGitHubGraphqlResponse(
  ctx: EgressResponseHookContext,
): boolean {
  if (
    ctx.request.method.toUpperCase() !== "POST" ||
    ctx.response.status !== 200
  ) {
    return false;
  }
  let upstreamUrl: URL;
  try {
    upstreamUrl = new URL(ctx.request.url);
  } catch {
    return false;
  }
  if (!isGitHubGraphqlUrl(upstreamUrl)) {
    return false;
  }
  const contentType = ctx.response.headers.get("content-type");
  return contentType ? /\bjson\b/i.test(contentType) : false;
}

const GITHUB_ERROR_BODY_LIMIT_BYTES = 4 * 1024;

export const GITHUB_ACCESS_DENIED_MESSAGE =
  "Resource not accessible by integration";

const GITHUB_ACCEPTED_PERMISSIONS_PATTERN =
  /^[a-z_]+=[a-z]+(?:\s*[,;]\s*[a-z_]+=[a-z]+)*$/;

function githubErrorMessage(bodyText: string | undefined): string | undefined {
  if (!bodyText) {
    return undefined;
  }
  try {
    const parsed = githubMessageSchema.safeParse(JSON.parse(bodyText));
    return parsed.success ? parsed.data.message.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function githubForbiddenPermissionDeniedMessage(
  ctx: EgressResponseHookContext,
): Promise<string | undefined> {
  const sso = ctx.response.headers.get("x-github-sso");
  if (sso?.startsWith("required")) {
    const url = sso
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("url="))
      ?.slice("url=".length);
    if (url && URL.parse(url)?.origin !== "https://github.com") {
      return "GitHub requires SAML SSO authorization for this credential.";
    }
    return `GitHub requires SAML SSO authorization for this credential.${url ? ` Authorize it at ${url}` : ""}`;
  }
  const message = githubErrorMessage(
    await ctx.response.readText(GITHUB_ERROR_BODY_LIMIT_BYTES),
  );
  if (message !== GITHUB_ACCESS_DENIED_MESSAGE) {
    return undefined;
  }
  const accepted = ctx.response.headers
    .get("x-accepted-github-permissions")
    ?.trim();
  return [
    `GitHub denied access: ${message}.`,
    ...(accepted && GITHUB_ACCEPTED_PERMISSIONS_PATTERN.test(accepted)
      ? [`This endpoint accepts these GitHub permissions: ${accepted}.`]
      : []),
  ].join(" ");
}

export async function githubPermissionDeniedMessage(
  ctx: EgressResponseHookContext,
): Promise<string | undefined> {
  if (ctx.response.status === 403) {
    return await githubForbiddenPermissionDeniedMessage(ctx);
  }
  if (!shouldInspectGitHubGraphqlResponse(ctx)) {
    return undefined;
  }
  const bodyText = await ctx.response.readText(
    GITHUB_GRAPHQL_RESPONSE_BODY_LIMIT_BYTES,
  );
  return bodyText ? githubGraphqlPermissionDeniedMessage(bodyText) : undefined;
}

type GitHubBodyWrite = {
  denialMessage: string;
  graphqlField:
    | "createIssue"
    | "createPullRequest"
    | "addPullRequestReview"
    | "addPullRequestReviewThreadReply"
    | "updateIssue"
    | "updatePullRequest";
  method: "PATCH" | "POST";
  operation:
    | "github.issue.create"
    | "github.issue.update"
    | "github.pull.comment.create"
    | "github.pull.create"
    | "github.pull.review.create"
    | "github.pull.update";
  restPath: RegExp;
};

const ISSUE_PATH = /^\/repos\/[^/]+\/[^/]+\/issues\/\d+$/;
const ISSUE_READ_DENIAL = `Use github_getIssue to read a GitHub issue, not gh issue view or gh api. Read comments with gh api repos/OWNER/REPO/issues/NUMBER/comments. ${CREATE_TOOL_ROUTING_GUIDANCE}`;

function isGitHubIssueRead(input: {
  graphql?: PluginGraphqlRequest;
  method: string;
  upstreamUrl: URL;
}): boolean {
  if (isGitHubGraphqlUrl(input.upstreamUrl)) {
    const operation =
      input.method === "POST"
        ? githubGraphqlOperation(input.graphql)
        : undefined;
    return (
      operation?.fields.some(
        (field) =>
          (field.name === "issue" || field.name === "issueOrPullRequest") &&
          field.arguments.length > 0,
      ) ?? false
    );
  }
  return (
    isGitHubApiUrl(input.upstreamUrl) &&
    HTTP_READ_METHODS.has(input.method) &&
    ISSUE_PATH.test(input.upstreamUrl.pathname.toLowerCase())
  );
}

const PULL_REQUEST_COMMENT_REACTIONS_PATH =
  /^\/repos\/[^/]+\/[^/]+\/(issues|pulls)\/comments\/[^/]+\/reactions(?:\/[^/]+)?$/;

const TOOL_ONLY_REST_WRITES = [
  {
    denialMessage:
      "GitHub issue comment edits must use the github_updateIssueComment tool, which only edits comments the bot posted.",
    method: "PATCH",
    operations: ["github.issue.comment.update"],
    restPath: /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/\d+$/,
  },
  {
    denialMessage:
      "GitHub comments must use the github_commentOnIssue or github_commentOnPullRequest tool, which owns requester attribution.",
    method: "POST",
    operations: ["github.issue.comment.create", "github.pull.comment.create"],
    restPath: /^\/repos\/[^/]+\/[^/]+\/issues\/[^/]+\/comments$/,
  },
  {
    denialMessage:
      "New inline review comments must use the comments field of the github_submitPullRequestReview tool. To reply in a review thread, use github_commentOnPullRequest with in_reply_to.",
    method: "POST",
    operations: [],
    restPath: /^\/repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/comments$/,
  },
  {
    denialMessage:
      "Reactions on a GitHub issue or pull request must use the github_reactToIssue tool.",
    method: "POST",
    operations: ["github.issue.reaction.create"],
    restPath: /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/reactions$/,
  },
] satisfies readonly {
  denialMessage: string;
  method: "PATCH" | "POST";
  operations: readonly string[];
  restPath: RegExp;
}[];

function toolOnlyRestWrite(method: string, upstreamUrl: URL) {
  if (!isGitHubApiUrl(upstreamUrl)) return undefined;
  const pathname = upstreamUrl.pathname.toLowerCase();
  return TOOL_ONLY_REST_WRITES.find(
    (write) => write.method === method && write.restPath.test(pathname),
  );
}

const GITHUB_BODY_WRITES = [
  {
    denialMessage: `GitHub issue creation must use the github_createIssue tool, which owns idempotency and the conversation footer. ${CREATE_TOOL_ROUTING_GUIDANCE}`,
    graphqlField: "createIssue",
    method: "POST",
    operation: "github.issue.create",
    restPath: /^\/repos\/[^/]+\/[^/]+\/issues$/,
  },
  {
    denialMessage: `GitHub pull request creation must use the github_createPullRequest tool, which owns idempotency and the conversation footer. ${CREATE_TOOL_ROUTING_GUIDANCE}`,
    graphqlField: "createPullRequest",
    method: "POST",
    operation: "github.pull.create",
    restPath: /^\/repos\/[^/]+\/[^/]+\/pulls$/,
  },
  {
    denialMessage: `GitHub pull request reviews must use the github_submitPullRequestReview tool. The tool posts to /repos/{owner}/{repo}/pulls/{number}/reviews. ${CREATE_TOOL_ROUTING_GUIDANCE}`,
    graphqlField: "addPullRequestReview",
    method: "POST",
    operation: "github.pull.review.create",
    restPath: /^\/repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/reviews$/,
  },
  {
    denialMessage: `GitHub review thread replies must use the github_commentOnPullRequest tool with in_reply_to. ${CREATE_TOOL_ROUTING_GUIDANCE}`,
    graphqlField: "addPullRequestReviewThreadReply",
    method: "POST",
    operation: "github.pull.comment.create",
    restPath: /^\/repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/comments\/[^/]+\/replies$/,
  },
  {
    denialMessage: `GitHub issue updates must use the github_updateIssue tool, which owns requester attribution and the conversation footer. ${CREATE_TOOL_ROUTING_GUIDANCE}`,
    graphqlField: "updateIssue",
    method: "PATCH",
    operation: "github.issue.update",
    restPath: /^\/repos\/[^/]+\/[^/]+\/issues\/[^/]+$/,
  },
  {
    denialMessage: `GitHub pull request updates must use the github_updatePullRequest tool, which owns requester attribution and the conversation footer. ${CREATE_TOOL_ROUTING_GUIDANCE}`,
    graphqlField: "updatePullRequest",
    method: "PATCH",
    operation: "github.pull.update",
    restPath: /^\/repos\/[^/]+\/[^/]+\/pulls\/[^/]+$/,
  },
] as const satisfies readonly GitHubBodyWrite[];

function githubApiWriteGrantName(
  method: string,
  upstreamUrl: URL,
): "installation-write" | "user-write" | undefined {
  const pathname = upstreamUrl.pathname.toLowerCase();
  if (!isGitHubApiUrl(upstreamUrl)) {
    return undefined;
  }
  if (
    method === "POST" &&
    /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/[^/]+\/dispatches$/.test(
      pathname,
    )
  ) {
    return "installation-write";
  }
  if (
    method === "POST" &&
    (/^\/repos\/[^/]+\/[^/]+\/actions\/runs\/[^/]+\/(cancel|rerun|rerun-failed-jobs)$/.test(
      pathname,
    ) ||
      /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/[^/]+\/rerun$/.test(pathname))
  ) {
    return "installation-write";
  }
  if (
    GITHUB_BODY_WRITES.some(
      (write) => write.method === method && write.restPath.test(pathname),
    )
  ) {
    return "installation-write";
  }
  if (
    (method === "POST" || method === "DELETE") &&
    /^\/repos\/[^/]+\/[^/]+\/issues\/[^/]+\/(labels|assignees)(?:\/[^/]+)?$/.test(
      pathname,
    )
  ) {
    return "installation-write";
  }
  if (
    (method === "POST" || method === "DELETE") &&
    /^\/repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/requested_reviewers$/.test(pathname)
  ) {
    return "installation-write";
  }
  if (
    method === "POST" &&
    /^\/repos\/[^/]+\/[^/]+\/stacks(?:\/[^/]+\/(add|unstack))?$/.test(pathname)
  ) {
    return "installation-write";
  }
  if (
    (method === "PATCH" || method === "DELETE") &&
    /^\/repos\/[^/]+\/[^/]+\/pulls\/comments\/[^/]+$/.test(pathname)
  ) {
    return "installation-write";
  }
  if (
    /^\/repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/reviews(?:\/[^/]+(?:\/(events|dismissals))?)?$/.test(
      pathname,
    ) &&
    !HTTP_READ_METHODS.has(method)
  ) {
    return "installation-write";
  }
  if (
    (method === "POST" || method === "DELETE") &&
    PULL_REQUEST_COMMENT_REACTIONS_PATH.test(pathname)
  ) {
    return "installation-write";
  }
  if (toolOnlyRestWrite(method, upstreamUrl)) {
    return "installation-write";
  }
  return undefined;
}

const HOST_GRAPHQL_MUTATIONS = [
  {
    field: "resolveReviewThread",
    operationName: "ResolveReviewThread",
    operationPrefix: "github.pull.review-thread.resolve:",
  },
  {
    field: "markPullRequestReadyForReview",
    operationName: "MarkPullRequestReadyForReview",
    operationPrefix: "github.pull.draft.update:",
  },
  {
    field: "convertPullRequestToDraft",
    operationName: "ConvertPullRequestToDraft",
    operationPrefix: "github.pull.draft.update:",
  },
  {
    field: "addReaction",
    operationName: "AddReviewReaction",
    operationPrefix: "github.pull.review-reaction.update:",
  },
  {
    field: "removeReaction",
    operationName: "RemoveReviewReaction",
    operationPrefix: "github.pull.review-reaction.update:",
  },
] as const;

function hostGraphqlMutationRepository(
  operation: string | undefined,
  method: string,
  upstreamUrl: URL,
  graphql: PluginGraphqlRequest | undefined,
): string | undefined {
  if (method !== "POST" || !isGitHubGraphqlUrl(upstreamUrl) || !operation) {
    return undefined;
  }
  const parsed = githubGraphqlOperation(graphql);
  const mutation = HOST_GRAPHQL_MUTATIONS.find(
    (candidate) =>
      operation.startsWith(candidate.operationPrefix) &&
      parsed?.type === "mutation" &&
      parsed.name === candidate.operationName &&
      parsed.rootFields.length === 1 &&
      parsed.rootFields[0] === candidate.field,
  );
  if (!mutation) return undefined;
  const repository = operation.slice(mutation.operationPrefix.length);
  return /^[^/]+\/[^/]+$/.test(repository) ? repository : undefined;
}

function isGitHubGraphqlMutation(
  method: string,
  upstreamUrl: URL,
  graphql: PluginGraphqlRequest | undefined,
  field: GitHubBodyWrite["graphqlField"],
): boolean {
  if (method !== "POST" || !isGitHubGraphqlUrl(upstreamUrl)) return false;
  const parsed = githubGraphqlOperation(graphql);
  return parsed?.type === "mutation" && parsed.rootFields.includes(field);
}

function applyGitHubEgressPolicy(input: {
  bodyText?: string;
  graphql?: PluginGraphqlRequest;
  method: string;
  operation?: string;
  upstreamUrl: URL;
}): void {
  if (
    isGitHubGraphqlUrl(input.upstreamUrl) &&
    input.graphql?.kind === "unreadable" &&
    input.graphql.reason === "too-large"
  ) {
    throw new EgressPolicyDenied(
      "GitHub GraphQL request body is too large to inspect before issuing credentials.",
    );
  }
  const reactionWrite =
    isGitHubApiUrl(input.upstreamUrl) &&
    (input.method === "POST" || input.method === "DELETE") &&
    PULL_REQUEST_COMMENT_REACTIONS_PATH.test(
      input.upstreamUrl.pathname.toLowerCase(),
    );
  if (reactionWrite) {
    const expectedOperation =
      input.method === "POST"
        ? "github.pull.comment-reaction.create"
        : "github.pull.comment-reaction.delete";
    enforceEgressPolicy({
      allowed: input.operation === expectedOperation,
      denialMessage:
        "GitHub pull request feedback reactions must use the github_updatePullRequestFeedback tool.",
    });
  }

  const toolOnlyWrite = toolOnlyRestWrite(input.method, input.upstreamUrl);
  if (toolOnlyWrite) {
    enforceEgressPolicy({
      allowed: toolOnlyWrite.operations.some(
        (operation) => operation === input.operation,
      ),
      denialMessage: toolOnlyWrite.denialMessage,
    });
  }

  if (isGitHubIssueRead(input)) {
    enforceEgressPolicy({
      allowed:
        input.operation === "github.issue.get" ||
        input.operation === "github.objects.cards.get",
      denialMessage: ISSUE_READ_DENIAL,
    });
  }

  assertGitHubPullRequestApprovalDenied({
    ...(input.bodyText !== undefined
      ? { bodyText: input.bodyText }
      : undefined),
    method: input.method,
    upstreamUrl: input.upstreamUrl,
  });

  const pathname = input.upstreamUrl.pathname.toLowerCase();
  const write = GITHUB_BODY_WRITES.find(
    (candidate) =>
      (candidate.method === input.method &&
        isGitHubApiUrl(input.upstreamUrl) &&
        candidate.restPath.test(pathname)) ||
      isGitHubGraphqlMutation(
        input.method,
        input.upstreamUrl,
        input.graphql,
        candidate.graphqlField,
      ),
  );
  if (!write) return;

  enforceEgressPolicy({
    allowed: input.operation === write.operation,
    denialMessage: write.denialMessage,
  });
}

function grantForAccess(
  access: PluginGrantAccess,
  reason: GitHubGrantReason,
  name: GitHubGrantName,
): GitHubGrant {
  return {
    name,
    access,
    reason,
    ...(name === "user-write"
      ? { requirements: USER_WRITE_REQUIREMENTS }
      : undefined),
  };
}

function requireRepositoryTarget(upstreamUrl: URL): GitHubRepository {
  const repository = githubRepositoryFromUrl(upstreamUrl);
  if (repository) {
    return repository;
  }
  throw new EgressPolicyDenied(
    "GitHub write request has no repository in its URL. Use a /repos/{owner}/{repo}/... URL or a GitHub tool for the operation.",
  );
}

export async function githubGrantForEgress(
  ctx: EgressHookContext,
  env: GitHubInstallationEnv,
): Promise<GitHubGrant> {
  const upstreamUrl = new URL(ctx.request.url);
  const grant = await selectGitHubGrant(ctx, env, upstreamUrl);
  if (isGitHubGraphqlUrl(upstreamUrl)) {
    await assertGitHubSandboxGraphqlBudgetLeft(ctx);
  }
  const repository = githubRepositoryFromUrl(upstreamUrl);
  return repository
    ? {
        ...grant,
        auditAttributes: {
          ...grant.auditAttributes,
          "app.github.repository": `${repository.owner}/${repository.name}`,
        },
      }
    : grant;
}

async function selectGitHubGrant(
  ctx: EgressHookContext,
  env: GitHubInstallationEnv,
  upstreamUrl: URL,
): Promise<GitHubGrant> {
  const method = ctx.request.method.toUpperCase();
  applyGitHubEgressPolicy({
    ...(ctx.request.bodyText !== undefined
      ? { bodyText: ctx.request.bodyText }
      : undefined),
    ...(ctx.request.graphql ? { graphql: ctx.request.graphql } : undefined),
    method,
    ...(ctx.request.operation
      ? { operation: ctx.request.operation }
      : undefined),
    upstreamUrl,
  });
  if (isGitHubAssetUploadRequest(method, upstreamUrl)) {
    return grantForAccess("write", "github.asset-upload", "user-write");
  }

  const smartHttpAccess = githubSmartHttpAccess(upstreamUrl);
  if (smartHttpAccess) {
    if (smartHttpAccess === "write") {
      const repository = requireRepositoryTarget(upstreamUrl);
      const grant = grantForAccess(
        "write",
        "github.installation-write",
        "installation-write",
      );
      if (
        method !== "POST" ||
        !upstreamUrl.pathname.toLowerCase().endsWith("/git-receive-pack")
      ) {
        return grant;
      }
      return {
        ...grant,
        auditAttributes: await assertGitHubPushAllowed({
          cache: ctx.cache,
          env,
          gitPush: ctx.request.gitPush,
          repository,
        }),
      };
    }
    return grantForAccess(
      smartHttpAccess,
      "github.git-read",
      "installation-read",
    );
  }

  const userReadReason = githubUserReadReason(method, upstreamUrl);
  if (userReadReason) {
    return grantForAccess("read", userReadReason, "user-read");
  }

  const writeGrantName = githubApiWriteGrantName(method, upstreamUrl);
  if (writeGrantName) {
    if (writeGrantName === "installation-write") {
      requireRepositoryTarget(upstreamUrl);
    }
    return grantForAccess(
      "write",
      writeGrantName === "user-write"
        ? "github.user-write"
        : "github.installation-write",
      writeGrantName,
    );
  }

  const hostMutationRepository = hostGraphqlMutationRepository(
    ctx.request.operation,
    method,
    upstreamUrl,
    ctx.request.graphql,
  );
  if (hostMutationRepository) {
    return {
      ...grantForAccess(
        "write",
        "github.installation-write",
        "installation-write",
      ),
      auditAttributes: { "app.github.repository": hostMutationRepository },
    };
  }

  const graphqlAccess = githubGraphqlAccess(
    method,
    upstreamUrl,
    ctx.request.graphql,
  );
  if (graphqlAccess) {
    if (graphqlAccess === "write") {
      throw new EgressPolicyDenied(
        "GitHub GraphQL mutations are not enabled for runtime credentials. Use the matching GitHub tool or a supported REST endpoint. For pull request reviews, use github_submitPullRequestReview. It posts to /repos/{owner}/{repo}/pulls/{number}/reviews.",
      );
    }
    return grantForAccess(
      graphqlAccess,
      "github.graphql-read",
      "installation-read",
    );
  }

  const access = HTTP_READ_METHODS.has(method) ? "read" : "write";
  if (access === "write") {
    throw new EgressPolicyDenied(
      "This GitHub write request is not supported. Use the matching GitHub tool or a supported REST endpoint.",
    );
  }
  return grantForAccess(access, "github.api-read", "installation-read");
}
