import pLimit from "p-limit";
import { githubAnnotatedObject } from "../annotations.js";
import {
  type AnnotatedObject,
  type CodeChangeInput,
  definePluginTool,
  EgressAuthRequired,
  PluginToolInputError,
  type WatchResult,
  type SubscribableResource,
  type PluginToolExecuteOptions,
  type PluginToolOutput,
  type PluginWorkOwner,
  type ToolRegistrationHookContext,
  pluginToolOutputSchema,
  watchResultSchema,
  subscribableResourceSchema,
} from "@sentry/junior-plugin-api";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { createPullRequestCall } from "../tool-support/guardian-call.js";
import {
  readRelatedWork,
  relatedWorkSchema,
  type RelatedWork,
} from "../tool-support/related-work.js";
import * as z from "zod";
import { appendGitHubFooter } from "../conversation-footer.js";
import { GitHubRequestError } from "../credential-support.js";
import { loadDefaultBranch } from "../default-branch.js";
import type { GitHubInstallationEnv } from "../webhooks/installation-requests.js";
import { publishSandboxImages } from "../tool-support/sandbox-images.js";
import {
  gitHubPullRequestCreateWatch,
  gitHubPullRequestSubscribable,
  type GitHubPullRequestSubscriptionConfig,
} from "../events/pull-request.js";
import {
  appendGitHubRequesterAttribution,
  assertGitHubPullRequestRequester,
  linkedGitHubLogin,
  parseGitHubLogin,
  requesterPerson,
  resolveGitHubRequester,
} from "../tool-support/attribution.js";
import type { GitHubDb } from "../db/database.js";
import { saveGitHubDraftReviewers } from "../pull-request-requesters/draft-reviewers.js";
import { setGitHubDraftChoice } from "../pull-request-requesters/draft-choices.js";
import { syncGitHubPullRequestRequesters } from "../pull-request-requesters/code-index.js";
import { recordGitHubPullRequestOpener } from "../pull-request-requesters/store.js";
import {
  stackGitHubPullRequest,
  stackTargetSchema,
  type GitHubPullRequestStack,
  type GitHubStackTarget,
} from "../tool-support/stack-pull-request.js";
import {
  checkPullRequestDescription,
  PULL_REQUEST_BODY_RULES,
} from "../tool-support/pull-request-description.js";
import {
  githubApi,
  githubErrorMessage,
  parseRepo,
  repoPath,
} from "../tool-support/github-api.js";
const GITHUB_PULL_REQUEST_CREATE_IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GITHUB_PULL_REQUEST_CREATE_LOCK_TTL_MS = 60_000;

class GitHubPullRequestCreateRejectedError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubPullRequestCreateRejectedError";
    this.status = status;
  }
}

const BODY_DESCRIPTION = `Pull request body. ${PULL_REQUEST_BODY_RULES}`;
const REVIEWERS_DESCRIPTION =
  "People to ask for a review: GitHub logins, emails, Slack mentions, or names. A person maps to their linked GitHub login. Set it only when the person names a reviewer. Without it, the tool asks the requester. A draft is asked once ready.";
const BASE_DESCRIPTION =
  "Base branch. Without it, the tool uses the repository's default branch.";
const DRAFT_DESCRIPTION =
  "Open the pull request as a draft. Default true. Set false only when the requester asks for a ready PR.";
const WHEN_CHECKS_PASS_DESCRIPTION =
  "Draft only, when the requester chose it: what happens once required checks pass. mark_ready: mark it ready, even when CODEOWNERS or AGENTS.md would hold it. keep_draft: keep it a draft, even after they approve.";
const ASSIGNEES_DESCRIPTION =
  "People to assign: GitHub logins, emails, Slack mentions, or names. A person maps to their linked GitHub login. Set this only when the person or instruction names who to assign. Without it, the tool assigns the requester's linked GitHub account.";

const createPullRequestInputSchema = Type.Object(
  {
    repo: Type.String({
      description: 'Repository in "owner/name" format.',
    }),
    title: Type.String({
      description: "Pull request title.",
    }),
    head: Type.String({
      description: "Head branch or owner:branch ref.",
    }),
    base: Type.Optional(
      Type.String({
        description: BASE_DESCRIPTION,
      }),
    ),
    body: Type.Optional(
      Type.String({
        description: BODY_DESCRIPTION,
      }),
    ),
    draft: Type.Optional(
      Type.Boolean({
        description: DRAFT_DESCRIPTION,
      }),
    ),
    when_checks_pass: Type.Optional(
      Type.Union([Type.Literal("keep_draft"), Type.Literal("mark_ready")], {
        description: WHEN_CHECKS_PASS_DESCRIPTION,
      }),
    ),
    reviewers: Type.Optional(
      Type.Array(Type.String(), {
        description: REVIEWERS_DESCRIPTION,
        minItems: 1,
      }),
    ),
    assignees: Type.Optional(
      Type.Array(Type.String(), {
        description: ASSIGNEES_DESCRIPTION,
        minItems: 1,
      }),
    ),
  },
  { additionalProperties: false },
);
type CreateGitHubPullRequestInput = Static<typeof createPullRequestInputSchema>;

const createPullRequestToolInputSchema = z
  .object({
    repo: z.string().describe('Repository in "owner/name" format.'),
    title: z.string().describe("Pull request title."),
    head: z.string().describe("Head branch or owner:branch ref."),
    base: z.string().describe(BASE_DESCRIPTION).optional(),
    body: z.string().describe(BODY_DESCRIPTION).optional(),
    draft: z.boolean().describe(DRAFT_DESCRIPTION).optional(),
    when_checks_pass: z
      .enum(["keep_draft", "mark_ready"])
      .describe(WHEN_CHECKS_PASS_DESCRIPTION)
      .optional(),
    reviewers: z
      .array(z.string())
      .min(1)
      .describe(REVIEWERS_DESCRIPTION)
      .optional(),
    assignees: z
      .array(z.string())
      .min(1)
      .describe(ASSIGNEES_DESCRIPTION)
      .optional(),
  })
  .strict();

const createPullRequestStateSchema = Type.Union([
  Type.Object(
    {
      createdAtMs: Type.Number(),
      input: Type.Optional(createPullRequestInputSchema),
      number: Type.Number(),
      /** GitHub's id of the pull request, for its opener's row. */
      pullRequestId: Type.Optional(Type.String()),
      // A state saved before Annotations stopped saving facts has these.
      // Nothing reads them.
      facts: Type.Optional(Type.Unknown()),
      sourceUpdatedAt: Type.Optional(Type.String()),
      description: Type.Optional(Type.String({ maxLength: 4000 })),
      status: Type.Literal("completed"),
      url: Type.String(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      createdAtMs: Type.Number(),
      input: Type.Optional(createPullRequestInputSchema),
      status: Type.Literal("pending"),
    },
    { additionalProperties: false },
  ),
]);

/**
 * Durable createPullRequest idempotency record; pending blocks retries and
 * completed replays the provider result.
 */
type CreatePullRequestState = Static<typeof createPullRequestStateSchema>;

interface GitHubPullRequestResult {
  /** GitHub's id of the pull request. Unset in a state saved before it. */
  id?: string | undefined;
  number: number;
  url: string;
}

interface GitHubPullRequestToolResult extends GitHubPullRequestResult {
  related_work?: RelatedWork;
  stack?: GitHubPullRequestStack;
  subscribable?: SubscribableResource;
  subscription?: WatchResult;
}

interface GitHubPullRequestStructuredResult
  extends PluginToolOutput, GitHubPullRequestToolResult {
  target: "createPullRequest";
}

const gitHubPullRequestDataSchema = z.object({
  number: z.number(),
  url: z.string(),
  related_work: relatedWorkSchema.optional(),
  stack: z
    .object({ number: z.number(), pull_requests: z.array(z.number()) })
    .optional(),
  subscribable: subscribableResourceSchema.optional(),
  subscription: watchResultSchema.optional(),
});

const gitHubPullRequestOutputSchema = pluginToolOutputSchema.merge(
  gitHubPullRequestDataSchema.extend({
    target: z.literal("createPullRequest"),
  }),
);

function parseCreatePullRequestInput(
  input: unknown,
): CreateGitHubPullRequestInput {
  let parsed: CreateGitHubPullRequestInput;
  try {
    parsed = Value.Parse(createPullRequestInputSchema, input);
  } catch (error) {
    throw new PluginToolInputError(
      "Invalid GitHub createPullRequest input. Check the arguments against the tool schema and call it again.",
      {
        cause: error,
      },
    );
  }
  if (parsed.when_checks_pass && !parsed.draft) {
    throw new PluginToolInputError(
      "when_checks_pass needs draft true. Set draft true, or omit when_checks_pass.",
    );
  }
  return parsed;
}

/**
 * Use the repository's default branch when the call names no base. The push
 * policy reads the same cached value before each push, so this rarely calls
 * GitHub.
 */
async function resolveBase(
  ctx: ToolRegistrationHookContext,
  env: GitHubInstallationEnv,
  input: CreateGitHubPullRequestInput,
): Promise<string> {
  if (input.base !== undefined) return input.base;
  const repo = parseRepo(input.repo);
  try {
    return await loadDefaultBranch(env, ctx.cache, repo);
  } catch (error) {
    if (
      error instanceof GitHubRequestError &&
      (error.status === 404 || error.status === 422)
    ) {
      throw new PluginToolInputError(
        `GitHub could not read the default branch of ${repo.ref} (HTTP ${error.status}). Check repo, or pass base.`,
        { cause: error },
      );
    }
    throw error;
  }
}

function nonEmptyString(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new PluginToolInputError(
      `${name} must not be empty. Set it and call the tool again.`,
    );
  }
  return value.trim();
}

function runtimeId(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new PluginToolInputError(
      `${name} is missing in this Turn. No change to the call can fix this.`,
    );
  }
  return value.trim();
}

function createPullRequestState(
  value: unknown,
): CreatePullRequestState | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return Value.Parse(createPullRequestStateSchema, value);
  } catch (error) {
    throw new Error("Invalid GitHub createPullRequest idempotency state.", {
      cause: error,
    });
  }
}

function isEgressAuthRequired(error: unknown): boolean {
  return (
    error instanceof EgressAuthRequired ||
    (error instanceof Error && error.name === "EgressAuthRequired")
  );
}

function isDefinitiveGitHubPullRequestCreateRejection(error: unknown): boolean {
  if (error instanceof PluginToolInputError) {
    return true;
  }
  if (!(error instanceof GitHubPullRequestCreateRejectedError)) {
    return false;
  }
  return [400, 401, 410].includes(error.status);
}

/** Build the GitHub REST create-PR request after the runtime owns body/footer shaping. */
function createGitHubPullRequestRequest(
  conversationId: string,
  input: CreateGitHubPullRequestInput,
  requester: PluginWorkOwner | undefined,
  dashboardUrl?: string,
): { body: unknown; path: string } {
  const repo = parseRepo(input.repo);
  const payload = {
    title: nonEmptyString(input.title, "title"),
    head: nonEmptyString(input.head, "head"),
    base: nonEmptyString(input.base, "base"),
    body: appendGitHubFooter(
      appendGitHubRequesterAttribution(input.body ?? "", requester),
      conversationId,
      dashboardUrl,
    ),
    ...(input.draft !== undefined ? { draft: input.draft } : undefined),
  };
  return { path: `${repoPath(repo)}/pulls`, body: payload };
}

/** The fields of a new pull request that Junior's code records keep. */
const createdCodeChangeSchema = z.object({
  base: z.object({
    repo: z.object({ full_name: z.string().min(1), id: z.number() }),
  }),
  created_at: z.iso.datetime({ offset: true }),
  id: z.number(),
  number: z.number(),
  title: z.string().min(1),
  updated_at: z.iso.datetime({ offset: true }),
  // The installation writes as the bot. Only a pull request that the bot
  // authored becomes a code change.
  user: z.object({ type: z.literal("Bot") }),
});

function codeChangeInput(
  pullRequest: z.infer<typeof createdCodeChangeSchema>,
): CodeChangeInput {
  return {
    number: pullRequest.number,
    openedAt: new Date(pullRequest.created_at),
    providerId: String(pullRequest.id),
    repository: {
      name: pullRequest.base.repo.full_name,
      providerId: String(pullRequest.base.repo.id),
    },
    state: "open",
    title: pullRequest.title,
    updatedAt: new Date(pullRequest.updated_at),
  };
}

/**
 * Record a new pull request in Junior's code records, linked to this
 * Conversation. A later call of the same Run can come before the `opened`
 * webhook, and Guardian reads this record for upkeep (`upkeep`). The webhook
 * records the same change again, and the newer update wins.
 */
async function recordCreatedCodeChange(
  ctx: ToolRegistrationHookContext,
  codeChange: CodeChangeInput,
  conversationId: string,
): Promise<void> {
  await ctx.codeChanges.record(codeChange);
  // `record` skips a change that a newer webhook already wrote, so the link
  // is its own write.
  await ctx.codeChanges.associateConversations({
    conversationIds: [conversationId],
    providerId: codeChange.providerId,
  });
}

async function createGitHubPullRequest(
  ctx: ToolRegistrationHookContext,
  request: { body: unknown; path: string },
): Promise<{
  createdPullRequest?: z.infer<typeof createdCodeChangeSchema>;
  pullRequestId?: string;
  result: GitHubPullRequestResult;
  stackTarget?: GitHubStackTarget;
}> {
  const response = await githubApi(ctx.egress, {
    operation: "github.pull.create",
    method: "POST",
    ...request,
  });
  const parsed = response.body;
  if (!response.ok) {
    const message = `GitHub pull request creation failed with HTTP ${response.status}: ${githubErrorMessage(
      parsed,
    )}`;
    // 404 and 422 mean the model named a missing repo or branch, or GitHub
    // rejected the requested change. The model can fix the input and retry.
    if (response.status === 404 || response.status === 422) {
      throw new PluginToolInputError(
        `${message}. Check repo, head, and base, and fix any field that GitHub names.`,
      );
    }
    throw new GitHubPullRequestCreateRejectedError(message, response.status);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      "GitHub pull request creation returned an invalid response.",
    );
  }
  const pullRequest = parsed as {
    html_url?: unknown;
    id?: unknown;
    number?: unknown;
  };
  if (
    typeof pullRequest.number !== "number" ||
    typeof pullRequest.html_url !== "string"
  ) {
    throw new Error(
      "GitHub pull request creation returned an invalid response.",
    );
  }
  const stackTarget = stackTargetSchema.safeParse(parsed);
  const created = createdCodeChangeSchema.safeParse(parsed);
  return {
    ...(created.success ? { createdPullRequest: created.data } : undefined),
    result: {
      number: pullRequest.number,
      url: pullRequest.html_url,
    },
    ...(typeof pullRequest.id === "number"
      ? { pullRequestId: String(pullRequest.id) }
      : undefined),
    ...(stackTarget.success ? { stackTarget: stackTarget.data } : undefined),
  };
}

/**
 * Save the opener of a pull request GitHub opened, and credit them on its
 * code change. A create with no Junior identity has no opener.
 */
async function recordOpener(
  ctx: ToolRegistrationHookContext,
  input: CreateGitHubPullRequestInput,
  state: { createdAtMs: number; number: number; pullRequestId?: string },
  requester: { conversationId: string; identityId: string | undefined },
): Promise<void> {
  const { conversationId, identityId } = requester;
  if (!identityId) return;
  const repo = parseRepo(input.repo);
  const db = ctx.db as GitHubDb;
  await recordGitHubPullRequestOpener(db, {
    conversationId,
    createdAt: new Date(state.createdAtMs),
    identityId,
    number: state.number,
    pullRequestId: state.pullRequestId,
    repositoryFullName: repo.ref,
  });
  // The `opened` webhook can record the code change before the row above.
  await syncGitHubPullRequestRequesters({
    codeChanges: ctx.codeChanges,
    db,
    numbers: [state.number],
    repositoryFullName: repo.ref,
  });
}

/**
 * Assign the named assignees, or else the requester. Assignment is optional:
 * provider failures must not fail PR creation.
 */
async function assignPullRequest(
  ctx: ToolRegistrationHookContext,
  input: CreateGitHubPullRequestInput,
  result: GitHubPullRequestResult,
  requester: PluginWorkOwner | undefined,
): Promise<void> {
  const requesterLogin = linkedGitHubLogin(requesterPerson(requester)?.user);
  const assignees =
    namedLogins(input.assignees, "assignee") ??
    (requesterLogin ? [requesterLogin] : []);
  if (assignees.length === 0) return;
  try {
    const repo = parseRepo(input.repo);
    const response = await githubApi(ctx.egress, {
      operation: "github.pull.assign",
      method: "POST",
      path: `${repoPath(repo)}/issues/${result.number}/assignees`,
      body: { assignees },
    });
    if (!response.ok) {
      ctx.log.warn("github.pull_request.assign_after_create.rejected", {
        number: result.number,
        repo: input.repo,
        status: response.status,
      });
    }
    // GitHub may ignore an ineligible assignee. An unassigned PR is acceptable.
  } catch (error) {
    ctx.log.warn("github.pull_request.assign_after_create.failed", {
      error: error instanceof Error ? error.message : String(error),
      number: result.number,
      repo: input.repo,
    });
  }
}

/**
 * Replace each named assignee or reviewer that is not a GitHub login, such as
 * an email, a Slack mention, or a name, with the linked GitHub login of the
 * person it names. Reject a value that no linked account verifies, before
 * GitHub opens the pull request.
 */
async function resolveNamedPeople(
  ctx: ToolRegistrationHookContext,
  people: {
    assignees?: string[] | undefined;
    reviewers?: string[] | undefined;
  },
): Promise<{ assignees?: string[]; reviewers?: string[] }> {
  const [assignees, reviewers] = await Promise.all([
    resolveLogins(ctx, people.assignees, "assignee"),
    resolveLogins(ctx, people.reviewers, "reviewer"),
  ]);
  return {
    ...(assignees ? { assignees } : undefined),
    ...(reviewers ? { reviewers } : undefined),
  };
}

// Each lookup can search Slack, so a long list does not fan out at once.
const PERSON_LOOKUP_CONCURRENCY = 4;

async function resolveLogins(
  ctx: ToolRegistrationHookContext,
  values: string[] | undefined,
  role: "assignee" | "reviewer",
): Promise<string[] | undefined> {
  if (!values) return undefined;
  return await pLimit(PERSON_LOOKUP_CONCURRENCY).map(values, async (value) => {
    const login = parseGitHubLogin(value);
    if (login) return login;
    const lookup = await ctx.users.findLinkedHandle(value, "github");
    const linked =
      lookup.status === "found" ? parseGitHubLogin(lookup.handle) : undefined;
    if (linked) return linked;
    throw new PluginToolInputError(
      lookup.status === "ambiguous"
        ? `More than one person matches ${role} ${value}. Name one person.`
        : lookup.status === "unlinked"
          ? `${role} ${value} has no linked GitHub account. Pass their GitHub login.`
          : `No person matches ${role} ${value}. Pass a GitHub login.`,
    );
  });
}

/** Return the logins of named reviewers or assignees. */
function namedLogins(
  values: string[] | undefined,
  role: "assignee" | "reviewer",
): string[] | undefined {
  return values?.map((value) => {
    const login = parseGitHubLogin(value);
    if (!login) {
      throw new PluginToolInputError(
        `Invalid GitHub ${role} login: ${value}. Pass a GitHub login, such as octocat.`,
      );
    }
    return login;
  });
}

/**
 * Save what the person asked for a draft: the reviewers that the
 * ready_for_review webhook asks, and what happens once its checks pass. With no
 * saved reviewers, that webhook asks the requester.
 */
async function saveDraftRequests(
  ctx: ToolRegistrationHookContext,
  input: CreateGitHubPullRequestInput,
  number: number,
): Promise<void> {
  if (!input.draft) return;
  const target = { number, repositoryFullName: parseRepo(input.repo).ref };
  if (input.when_checks_pass) {
    await setGitHubDraftChoice(ctx.state, target, input.when_checks_pass);
  }
  const named = namedLogins(input.reviewers, "reviewer");
  if (named) await saveGitHubDraftReviewers(ctx.state, target, named);
}

/**
 * Ask the named reviewers, or else the requester, to review a new pull
 * request. A draft waits until it is ready for review. The request is
 * optional: provider failures must not fail PR creation.
 */
async function requestPullRequestReviewers(
  ctx: ToolRegistrationHookContext,
  input: CreateGitHubPullRequestInput,
  result: GitHubPullRequestResult,
  requester: PluginWorkOwner | undefined,
): Promise<void> {
  const named = namedLogins(input.reviewers, "reviewer");
  const repo = parseRepo(input.repo);
  try {
    if (input.draft) {
      await saveDraftRequests(ctx, input, result.number);
      return;
    }
    const requesterLogin = linkedGitHubLogin(requesterPerson(requester)?.user);
    const reviewers = named ?? (requesterLogin ? [requesterLogin] : []);
    if (reviewers.length === 0) return;
    const response = await githubApi(ctx.egress, {
      operation: "github.pull.request_reviewers",
      method: "POST",
      path: `${repoPath(repo)}/pulls/${result.number}/requested_reviewers`,
      body: { reviewers },
    });
    if (!response.ok) {
      ctx.log.warn(
        "github.pull_request.request_reviewers_after_create.rejected",
        {
          number: result.number,
          repo: input.repo,
          status: response.status,
        },
      );
    }
  } catch (error) {
    ctx.log.warn("github.pull_request.request_reviewers_after_create.failed", {
      error: error instanceof Error ? error.message : String(error),
      number: result.number,
      repo: input.repo,
    });
  }
}

function gitHubPullRequestToolResult(
  input: CreateGitHubPullRequestInput,
  result: GitHubPullRequestResult,
  canSubscribe: boolean,
  omitSuggestedEvents?: readonly string[],
): GitHubPullRequestToolResult {
  const repo = parseRepo(input.repo);
  const subscribable = gitHubPullRequestSubscribable({
    canSubscribe,
    number: result.number,
    repo: `${repo.owner}/${repo.name}`,
    ...(omitSuggestedEvents ? { omitSuggestedEvents } : undefined),
  });
  return {
    number: result.number,
    url: result.url,
    ...(subscribable ? { subscribable } : undefined),
  };
}

async function gitHubPullRequestStructuredResult(
  ctx: ToolRegistrationHookContext,
  input: CreateGitHubPullRequestInput,
  result: GitHubPullRequestResult,
  subscriptionConfig?: GitHubPullRequestSubscriptionConfig,
  stack?: GitHubPullRequestStack,
): Promise<GitHubPullRequestStructuredResult> {
  // Subscribe first. Only prune suggested events after a successful forced
  // subscription so a failed side effect still leaves the created PR usable.
  const relatedWork = await readRelatedWork(ctx, input);
  const related = relatedWork ? { related_work: relatedWork } : undefined;
  const base = {
    ...gitHubPullRequestToolResult(input, result, ctx.events.canSubscribe),
    ...related,
  };
  const objectAnnotations: AnnotatedObject[] = [
    {
      action: "created",
      ...githubAnnotatedObject({
        id: result.id,
        repo: input.repo,
        number: result.number,
        title: input.title,
        url: result.url,
        objectType: "code_change",
      }),
    },
  ];
  if (!subscriptionConfig || !base.subscribable) {
    return {
      objectAnnotations,
      target: "createPullRequest",
      ...base,
      ...(stack ? { stack } : undefined),
    };
  }
  try {
    const subscription = await ctx.events.subscribe({
      ...gitHubPullRequestCreateWatch(subscriptionConfig, {
        draft: input.draft === true,
      }),
      resource: base.subscribable,
    });
    // Quiet Events stay suggested, so the agent can still watch a close
    // when a person asks to hear about it.
    const data = {
      ...gitHubPullRequestToolResult(
        input,
        result,
        ctx.events.canSubscribe,
        subscription.events,
      ),
      ...related,
    };
    return {
      objectAnnotations,
      target: "createPullRequest",
      ...data,
      ...(stack ? { stack } : undefined),
      subscription,
    };
  } catch (error) {
    ctx.log.warn("github.pull_request.subscribe_after_create.failed", {
      error: error instanceof Error ? error.message : String(error),
      number: result.number,
      repo: input.repo,
    });
    return {
      objectAnnotations,
      target: "createPullRequest",
      ...base,
      ...(stack ? { stack } : undefined),
    };
  }
}

/** Own PR creation so provider writes use host egress and the footer stays deterministic. */
export function createGitHubPullRequestTool(
  /** Reads the default branch when the call names no base. */
  installationEnv: GitHubInstallationEnv,
  subscriptionConfig?: GitHubPullRequestSubscriptionConfig,
  /** Set when the description check experiment is on. */
  descriptionChecks = false,
) {
  return definePluginTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Create a GitHub pull request with a runtime-owned conversation footer. By default it assigns the pull request to the requester's linked GitHub account and asks for a review when available. Use this instead of shelling out to gh pr create when creating pull requests.",
    exposure: "direct",
    inputSchema: createPullRequestToolInputSchema,
    guardian: (input, ctx) => createPullRequestCall(input, ctx),
    outputSchema: gitHubPullRequestOutputSchema,
    async execute(
      input: z.output<typeof createPullRequestToolInputSchema>,
      options: PluginToolExecuteOptions,
      ctx: ToolRegistrationHookContext,
    ) {
      // People fields skip the Slack mention rewrite that other text gets:
      // an unlinked person's mention would become a name and lose the Slack
      // user ID that the lookup needs.
      const { assignees, reviewers, ...text } = input;
      const [githubText, people] = await Promise.all([
        ctx.users.replaceSlackMentions(text, "github"),
        resolveNamedPeople(ctx, { assignees, reviewers }),
      ]);
      // After the people lookup, so an unknown person publishes no image.
      const parsedInput = parseCreatePullRequestInput(
        await publishSandboxImages(ctx, {
          ...githubText,
          ...people,
          // A ready PR asks its reviewers at once. A draft asks them only
          // once its required checks pass.
          draft: githubText.draft ?? true,
        }),
      );
      const conversationId = runtimeId(ctx.conversationId, "conversationId");
      const toolCallId = runtimeId(options?.toolCallId, "toolCallId");
      const key = `createPullRequest:${conversationId}:${toolCallId}`;
      const attempt = await ctx.state.withLock(
        `${key}:lock`,
        GITHUB_PULL_REQUEST_CREATE_LOCK_TTL_MS,
        async () => {
          const state = createPullRequestState(await ctx.state.get(key));
          if (state?.status === "completed") {
            const completedInput = state.input ?? parsedInput;
            // The call can stop after it saves this state but before it saves
            // the opener, so a retry saves the opener again.
            const requester = await resolveGitHubRequester(ctx);
            await recordOpener(ctx, completedInput, state, {
              conversationId,
              identityId: requesterPerson(requester)?.identity?.id,
            });
            // The same stop can drop what the person asked for a draft.
            await saveDraftRequests(ctx, completedInput, state.number);
            const completedResult = {
              id: state.pullRequestId,
              number: state.number,
              url: state.url,
            };
            return await gitHubPullRequestStructuredResult(
              ctx,
              completedInput,
              completedResult,
              subscriptionConfig,
            );
          }
          if (state?.status === "pending") {
            throw new Error(
              "GitHub pull request creation for this tool call has an uncertain pending result; refusing to create a duplicate pull request.",
            );
          }
          const requester = await resolveGitHubRequester(ctx);
          assertGitHubPullRequestRequester(requester);
          if (descriptionChecks) {
            await checkPullRequestDescription(
              ctx.decider,
              parsedInput.body ?? "",
            );
          }
          const identityId = requesterPerson(requester)?.identity?.id;
          const createInput = {
            ...parsedInput,
            base: await resolveBase(ctx, installationEnv, parsedInput),
          };
          const request = createGitHubPullRequestRequest(
            conversationId,
            createInput,
            requester,
            ctx.conversationLink?.url,
          );
          const pendingState: CreatePullRequestState = {
            status: "pending",
            createdAtMs: Date.now(),
            input: createInput,
          };
          await ctx.state.set(
            key,
            pendingState,
            GITHUB_PULL_REQUEST_CREATE_IDEMPOTENCY_TTL_MS,
          );
          let createdPullRequest:
            | z.infer<typeof createdCodeChangeSchema>
            | undefined;
          let result: GitHubPullRequestResult;
          let pullRequestId: string | undefined;
          let stackTarget: GitHubStackTarget | undefined;
          try {
            ({ createdPullRequest, pullRequestId, result, stackTarget } =
              await createGitHubPullRequest(ctx, request));
          } catch (error) {
            if (
              isEgressAuthRequired(error) ||
              isDefinitiveGitHubPullRequestCreateRejection(error)
            ) {
              await ctx.state.delete(key);
            }
            throw error;
          }
          const completedState: Extract<
            CreatePullRequestState,
            { status: "completed" }
          > = {
            ...pendingState,
            status: "completed",
            number: result.number,
            ...(pullRequestId === undefined ? undefined : { pullRequestId }),
            url: result.url,
          };
          try {
            await ctx.state.set(
              key,
              completedState,
              GITHUB_PULL_REQUEST_CREATE_IDEMPOTENCY_TTL_MS,
            );
          } catch (error) {
            throw new Error(
              "GitHub pull request was created, but the runtime could not persist the completed pull request state.",
              { cause: error },
            );
          }
          // Before the opener, so its requester credit finds the change.
          if (createdPullRequest) {
            await recordCreatedCodeChange(
              ctx,
              codeChangeInput(createdPullRequest),
              conversationId,
            );
          }
          await recordOpener(ctx, parsedInput, completedState, {
            conversationId,
            identityId,
          });
          await assignPullRequest(ctx, parsedInput, result, requester);
          await requestPullRequestReviewers(
            ctx,
            parsedInput,
            result,
            requester,
          );
          const stack = stackTarget
            ? await stackGitHubPullRequest(ctx, stackTarget)
            : undefined;
          return await gitHubPullRequestStructuredResult(
            ctx,
            parsedInput,
            { ...result, id: pullRequestId },
            subscriptionConfig,
            stack,
          );
        },
      );
      if (!attempt.acquired) {
        throw new Error(
          "GitHub pull request creation for this tool call is already running; refusing to create a duplicate pull request.",
        );
      }
      return attempt.value;
    },
  });
}
