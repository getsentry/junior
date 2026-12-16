import type {
  ThreadInboxItemChange,
  ObjectSubject,
  PluginCache,
  PluginCodeChanges,
  PluginThreadInboxItems,
  PluginLogger,
  PluginStartedTaskContext,
  PluginStartedTaskDefinition,
  PluginState,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import {
  GITHUB_INBOX_SUBJECTS,
  pullRequestSubject,
} from "../inbox-subjects.js";
import {
  ENDED_REASONS,
  showPullRequestItem,
  type EndedState,
} from "./pull-request-item.js";
import { GitHubRequestError } from "../credential-support.js";
import {
  type GitHubPullRequestFields,
  githubObjectCacheKey,
  writeGitHubPullRequestReviewState,
} from "../object-cache.js";
import { githubReviewDecision } from "../pull-request-graphql.js";
import { type GitHubDb, gitHubDbSchema } from "../db/database.js";
import type { GitHubPullRequestAction } from "../db/schema.js";
import {
  conflictGone,
  inLimbo,
  latestActivity,
  nextAction,
  requesterFeedback,
  sameLogin,
  timeOf,
} from "./pull-request-next-action.js";
import {
  claimGitHubPullRequestReadySync,
  findGitHubPullRequest,
  releaseGitHubPullRequestReadySync,
  setGitHubPullRequestNextAction,
} from "../pull-request-outcomes/store.js";
import { GITHUB_CONFLICT_GONE_REASON } from "../merge-conflict-checks/policy.js";
import {
  listGitHubPullRequestOpeners,
  recordGitHubPullRequestOpenerId,
} from "../pull-request-requesters/store.js";
import {
  dropHeldGitHubReviewAsk,
  type GitHubReviewAskReason,
  markGitHubReviewAsked,
  readGitHubReviewAsked,
  type GitHubReviewAsked,
  readHeldGitHubReviewAsk,
  readGitHubRequiredChecksPass,
  readReviewAgainReadiness,
} from "../pull-request-review-again.js";
import { linkedGitHubLogin } from "../tool-support/attribution.js";
import { gitHubTaskWindow } from "../task-windows.js";
import { checkSuitePullRequests } from "./check-suite.js";
import {
  dropGitHubReviewRequested,
  markGitHubReviewRequested,
  readGitHubReviewRequested,
  takeGitHubReviewAskedBySync,
} from "./review-requests.js";
import { askRequesterToReview } from "./ask-requester.js";
import { logFailOpenFailure } from "./fail-open-log.js";
import { GitHubGraphqlError } from "./graphql-request.js";
import {
  loadGraphqlRateLimitReset,
  loadRepositoryMergeAccess,
  loadReviewAgainReader,
  requestPullRequestReviewers,
  type GitHubInstallationEnv,
} from "./installation-requests.js";
import {
  loadPullRequestMergeState,
  type GitHubPullRequestMergeState,
} from "./pull-request-merge-state.js";
import { botUserIdFromEmail } from "./ownership.js";
import { finishJuniorDraft } from "./pull-request-draft.js";
import type { GitHubPullRequestTarget } from "./pull-request-people.js";

const PULL_REQUEST_SYNC_CONCURRENCY = 5;

const READY_SYNC_STALE_MS = 60_000;

const ACTION_EVENTS: Record<string, ReadonlySet<string>> = {
  pull_request: new Set([
    "auto_merge_disabled",
    "auto_merge_enabled",
    "closed",
    "converted_to_draft",
    "dequeued",
    "edited",
    "enqueued",
    "ready_for_review",
    "reopened",
    "review_request_removed",
    "review_requested",
    "synchronize",
  ]),
  pull_request_review: new Set(["dismissed", "submitted"]),
};

export interface GitHubPullRequestActionTarget extends GitHubPullRequestTarget {
  commentBy?: string;
  now?: true;
  reviewRequested?: string;
}

const repositorySchema = z.object({ full_name: z.string().min(1) });

const pullRequestWebhookSchema = z.object({
  action: z.string(),
  changes: z.object({ base: z.unknown().optional() }).optional(),
  pull_request: z.object({ number: z.number().int().positive() }),
  repository: repositorySchema,
  requested_reviewer: z.object({ login: z.string().min(1) }).nullish(),
});

const commentWebhookSchema = z.object({
  action: z.literal("created"),
  comment: z.object({
    user: z.object({ login: z.string().min(1) }).nullable(),
  }),
  issue: z
    .object({ number: z.number().int().positive(), pull_request: z.object({}) })
    .optional(),
  pull_request: z.object({ number: z.number().int().positive() }).optional(),
  repository: repositorySchema,
});

export function pullRequestActionTargets(
  eventName: string,
  body: unknown,
): GitHubPullRequestActionTarget[] {
  if (eventName === "check_suite") return checkSuitePullRequests(body);
  if (
    eventName === "issue_comment" ||
    eventName === "pull_request_review_comment"
  ) {
    const parsed = commentWebhookSchema.safeParse(body);
    if (!parsed.success) return [];
    const { comment, repository } = parsed.data;
    const number = (parsed.data.issue ?? parsed.data.pull_request)?.number;
    if (number === undefined || !comment.user) return [];
    return [
      {
        commentBy: comment.user.login,
        number,
        repositoryFullName: repository.full_name,
      },
    ];
  }
  const actions = ACTION_EVENTS[eventName];
  const parsed = pullRequestWebhookSchema.safeParse(body);
  if (
    !actions ||
    !parsed.success ||
    !actions.has(parsed.data.action) ||
    (parsed.data.action === "edited" && !parsed.data.changes?.base)
  ) {
    return [];
  }
  const { action } = parsed.data;
  const reviewer =
    action === "review_requested"
      ? parsed.data.requested_reviewer?.login
      : undefined;
  return [
    {
      number: parsed.data.pull_request.number,
      repositoryFullName: parsed.data.repository.full_name,
      ...((action === "closed" || action === "review_requested") && {
        now: true as const,
      }),
      ...(reviewer ? { reviewRequested: reviewer } : undefined),
    },
  ];
}

export async function endedGitHubPullRequestItemChanges(args: {
  db: GitHubDb;
  state: EndedState;
  target: GitHubPullRequestTarget & { pullRequestId: string };
}): Promise<
  { conversationId: string; inboxItems: ThreadInboxItemChange[] } | undefined
> {
  const { target } = args;
  const conversationId = (
    await listGitHubPullRequestOpeners(args.db, {
      numbers: [target.number],
      repositoryFullName: target.repositoryFullName,
    })
  ).get(target.number)?.conversationId;
  if (!conversationId) return undefined;
  const reason = ENDED_REASONS[args.state];
  return {
    conversationId,
    inboxItems: [
      GITHUB_INBOX_SUBJECTS.pullRequest,
      GITHUB_INBOX_SUBJECTS.mergeConflict,
    ].map((kind) => ({
      close: {
        subject: pullRequestSubject(kind, target.pullRequestId),
        ...reason,
      },
      threadId: conversationId,
    })),
  };
}

async function requestReviewAgain(
  args: {
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  },
  target: GitHubPullRequestTarget,
  login: string,
): Promise<boolean> {
  try {
    await requestPullRequestReviewers(args.env, {
      ...target,
      reviewers: [login],
    });
    return true;
  } catch (error) {
    logFailOpenFailure(args.log, "GitHub review request again failed", error, {
      number: target.number,
      repository: target.repositoryFullName,
    });
    return false;
  }
}

async function askRequesterAgain(
  args: {
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
    state: PluginState;
  },
  target: GitHubPullRequestTarget,
  state: GitHubPullRequestMergeState,
  login: string,
): Promise<GitHubPullRequestMergeState | "changed" | undefined> {
  try {
    return await askRequesterToReview(args, target, state, login);
  } catch (error) {
    logFailOpenFailure(args.log, "GitHub review request again failed", error, {
      number: target.number,
      repository: target.repositoryFullName,
    });
    return undefined;
  }
}

async function askHeldReview(
  args: {
    botEmail: string | undefined;
    cache: PluginCache;
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
    state: PluginState;
  },
  target: GitHubPullRequestTarget,
  state: GitHubPullRequestMergeState,
  requesterLogin: string | undefined,
): Promise<{ reason: GitHubReviewAskReason; reviewer: string } | undefined> {
  const held = await readHeldGitHubReviewAsk(args.state, target);
  if (!held) return undefined;
  const heldAt = new Date(held.at);
  const botUserId = botUserIdFromEmail(args.botEmail);
  const actedSince = state.activity.some(
    (entry) =>
      entry.kind === "author" &&
      sameLogin(entry.login, held.reviewer) &&
      entry.at > heldAt,
  );
  if (state.state !== "open" || actedSince || botUserId === undefined) {
    await dropHeldGitHubReviewAsk(args.state, target);
    return undefined;
  }
  const [owner = "", name = ""] = target.repositoryFullName.split("/");
  const readiness = await readReviewAgainReadiness(
    await loadReviewAgainReader(
      args.env,
      args.cache,
      target.repositoryFullName,
    ),
    {
      botUserId,
      isRequester: async () => sameLogin(held.reviewer, requesterLogin),
      marked: held.marked,
      name,
      number: target.number,
      owner,
      reviewer: held.reviewer,
    },
  );
  if (readiness === "checks") return undefined;
  if (readiness === "ready") {
    if (await requestReviewAgain(args, target, held.reviewer)) {
      await dropHeldGitHubReviewAsk(args.state, target);
    }
    return { reason: held.reason, reviewer: held.reviewer };
  }
  await dropHeldGitHubReviewAsk(args.state, target);
  return undefined;
}

async function askReason(
  state: PluginState,
  target: GitHubPullRequestTarget,
  args: {
    asked: { reason: GitHubReviewAskReason; reviewer: string } | undefined;
    requesterAt: Date | undefined;
    requesterLogin: string | undefined;
  },
): Promise<
  { mark?: GitHubReviewAsked; reason: GitHubReviewAskReason } | undefined
> {
  if (args.asked !== undefined) {
    return sameLogin(args.asked.reviewer, args.requesterLogin)
      ? { reason: args.asked.reason }
      : undefined;
  }
  const asked = await readGitHubReviewAsked(state, target);
  return asked &&
    sameLogin(asked.reviewer, args.requesterLogin) &&
    timeOf(args.requesterAt) <= Date.parse(asked.at)
    ? { mark: asked, reason: asked.reason ?? "handled" }
    : undefined;
}

interface PullRequestActionSyncContext {
  askAfterRequesterActed?: boolean | undefined;
  botEmail: string | undefined;
  cache: PluginCache;
  codeChanges: Pick<PluginCodeChanges, "list">;
  db: GitHubDb;
  env: GitHubInstallationEnv;
  findLinkedIdentityIds(
    logins: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  loadGitHubLogin?:
    | ((identityId: string) => Promise<string | undefined>)
    | undefined;
  log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  inboxItems: PluginThreadInboxItems;
  objectChanged(subject: ObjectSubject): Promise<void>;
  state: PluginState;
}

function cardReview(
  state: GitHubPullRequestMergeState,
): GitHubPullRequestFields["review"] {
  const decision = githubReviewDecision(state.reviewDecision);
  if (decision || state.state !== "open" || state.draft) return decision;
  if (state.reviewOutcome === "changesRequested") return "changes_requested";
  return state.reviewOutcome === "approved" ? "approved" : null;
}

async function cacheReviewState(
  args: Pick<PullRequestActionSyncContext, "cache" | "objectChanged">,
  target: GitHubPullRequestTarget,
  pullRequestId: string,
  state: GitHubPullRequestMergeState,
  startedAtMs: number,
): Promise<void> {
  const review = cardReview(state);
  const changed = await writeGitHubPullRequestReviewState(
    args.cache,
    githubObjectCacheKey("pulls", target.repositoryFullName, target.number),
    {
      draft: state.draft,
      headSha: state.headSha,
      requestedReviewers: state.reviewRequestLogins,
      ...(review !== undefined && { review }),
      startedAtMs,
      updatedAt: state.updatedAt,
    },
  );
  if (changed) {
    await args.objectChanged({
      id: pullRequestId,
      kind: GITHUB_INBOX_SUBJECTS.pullRequest,
    });
  }
}

async function syncOne(
  args: PullRequestActionSyncContext,
  target: GitHubPullRequestActionTarget,
): Promise<"busy" | undefined> {
  const opener = (
    await listGitHubPullRequestOpeners(args.db, {
      numbers: [target.number],
      repositoryFullName: target.repositoryFullName,
    })
  ).get(target.number);
  if (!opener?.conversationId) return;
  const items = args.inboxItems.forThread(opener.conversationId);
  const requesterLogin = await args.loadGitHubLogin?.(opener.identityId);
  const pullRequestId = (await findGitHubPullRequest(args.codeChanges, target))
    ?.providerId;
  if (!pullRequestId) return;
  if (!opener.pullRequestId) {
    await recordGitHubPullRequestOpenerId(args.db, {
      conversationId: opener.conversationId,
      number: target.number,
      pullRequestId,
      repositoryFullName: target.repositoryFullName,
    });
  }
  if (target.reviewRequested) {
    if (
      await takeGitHubReviewAskedBySync(
        args.state,
        target,
        target.reviewRequested,
      )
    ) {
      return;
    }
    await markGitHubReviewRequested(args.state, target, target.reviewRequested);
  }
  const claim = await claimGitHubPullRequestReadySync(args.db, pullRequestId, {
    now: new Date(),
    staleMs: READY_SYNC_STALE_MS,
  });
  if (claim === "held") return "busy";
  if (!claim) return;
  const { id } = claim;
  let saved = claim.action;
  let requests: number | undefined = claim.requests;
  let failure: unknown;
  let askedRequester = false;
  let draftChecked = false;
  const check = async (
    previous: GitHubPullRequestAction | undefined,
    known?: GitHubPullRequestMergeState,
  ): Promise<GitHubPullRequestAction | undefined> => {
    const startedAtMs = Date.now();
    const state =
      known ??
      (await loadPullRequestMergeState(args.env, target, requesterLogin));
    await cacheReviewState(args, target, pullRequestId, state, startedAtMs);
    const activity = latestActivity(state.activity, requesterLogin);
    const asked = await askHeldReview(args, target, state, requesterLogin);
    const ask = await askReason(args.state, target, {
      asked,
      requesterAt: activity.requesterAt,
      requesterLogin,
    });
    const reason = ask?.reason;
    if (!draftChecked && state.draft) {
      draftChecked = true;
      const moved = await finishJuniorDraft(args, target, state, {
        login: requesterLogin,
        questionOpen: reason === "question",
      });
      if (moved) {
        return await check(previous, moved === "changed" ? undefined : moved);
      }
    }
    const requester = {
      actedLast: timeOf(activity.requesterAt) > timeOf(activity.askedAt),
      askedAgain: asked !== undefined && reason !== undefined,
      feedback: requesterFeedback(state, activity),
      login: requesterLogin,
      readiedLast: timeOf(activity.readiedAt) > timeOf(activity.askedAt),
    };
    const decide = (mergeAccess: boolean) =>
      nextAction(state, { ...requester, mergeAccess }, previous);
    const withAccess = decide(true);
    const mergeAccess =
      withAccess?.action === "merge" || previous === "merge"
        ? requesterLogin !== undefined &&
          (await loadRepositoryMergeAccess(args.env, args.cache, {
            login: requesterLogin,
            repositoryFullName: target.repositoryFullName,
          }))
        : undefined;
    const next = mergeAccess === false ? decide(false) : withAccess;
    if (
      !askedRequester &&
      requesterLogin &&
      next !== undefined &&
      next.action === undefined &&
      inLimbo(state, activity, requesterLogin) &&
      (args.askAfterRequesterActed || activity.actedAt === undefined)
    ) {
      const [owner = "", name = ""] = target.repositoryFullName.split("/");
      const checksPass = await readGitHubRequiredChecksPass(
        await loadReviewAgainReader(
          args.env,
          args.cache,
          target.repositoryFullName,
        ),
        { name, number: target.number, owner },
      );
      if (checksPass) {
        askedRequester = true;
        const asked = await askRequesterAgain(
          args,
          target,
          state,
          requesterLogin,
        );
        if (asked) {
          return await check(previous, asked === "changed" ? undefined : asked);
        }
      }
    }
    const showsAsk =
      next?.action === "review" || next?.action === "review_draft";
    const changed =
      next !== undefined &&
      (next.action !== previous ||
        (reason === "question" && showsAsk && !ask?.mark?.shown));
    const action = next === undefined ? previous : next.action;
    if (changed) {
      await setGitHubPullRequestNextAction(args.db, pullRequestId, next.action);
    }
    let shown = false;
    try {
      if (next !== undefined || previous === undefined) {
        const reviewers = state.requestedReviewers.filter(
          (login) => !sameLogin(login, requesterLogin),
        );
        const newlyRequested = await readGitHubReviewRequested(
          args.state,
          target,
          reviewers,
        );
        const linked = await args.findLinkedIdentityIds(reviewers);
        await showPullRequestItem(items, {
          action,
          mergeAccess,
          askedReviewerIdentityIds: newlyRequested.flatMap(
            (login) => linked.get(login) ?? [],
          ),
          number: target.number,
          previous,
          pullRequestId,
          reason,
          requester: {
            asked: changed && next.action !== undefined,
            identityId: opener.identityId,
          },
          reviewerIdentityIds: reviewers.flatMap(
            (login) => linked.get(login.toLowerCase()) ?? [],
          ),
          state,
        });
        shown = true;
        await dropGitHubReviewRequested(args.state, target, newlyRequested);
      }
      if (state.state !== "open" || conflictGone(state)) {
        await items.close({
          subject: pullRequestSubject(
            GITHUB_INBOX_SUBJECTS.mergeConflict,
            pullRequestId,
          ),
          ...(state.state === "open"
            ? { reason: GITHUB_CONFLICT_GONE_REASON, status: "done" as const }
            : ENDED_REASONS[state.state]),
        });
      }
      if (changed && showsAsk && ask?.mark && !ask.mark.shown) {
        await markGitHubReviewAsked(args.state, target, {
          ...ask.mark,
          shown: true,
        });
      }
    } catch (error) {
      if (changed && !shown) {
        await setGitHubPullRequestNextAction(args.db, pullRequestId, previous);
      }
      throw error;
    }
    return changed ? next.action : previous;
  };
  while (requests !== undefined) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- Each check reads GitHub again for the requests that came in during the check before.
      saved = await check(saved);
    } catch (error) {
      failure ??= error;
    }
    // oxlint-disable-next-line no-await-in-loop -- Each check reads GitHub again for the requests that came in during the check before.
    requests = await releaseGitHubPullRequestReadySync(args.db, pullRequestId, {
      id,
      requests,
    });
  }
  if (failure !== undefined) throw failure;
  return undefined;
}

export const GITHUB_PULL_REQUEST_ACTION_SYNC_TASK = "syncPullRequestAction";

export async function startPullRequestActionSyncs(args: {
  db: GitHubDb;
  loadGitHubLogin: PullRequestActionSyncContext["loadGitHubLogin"];
  nowMs: number;
  targets: GitHubPullRequestActionTarget[];
  tasks: PluginTaskStarter;
}): Promise<void> {
  const [first] = args.targets;
  if (!first) return;
  const openers = await listGitHubPullRequestOpeners(args.db, {
    numbers: args.targets.map((target) => target.number),
    repositoryFullName: first.repositoryFullName,
  });
  await pLimit(PULL_REQUEST_SYNC_CONCURRENCY).map(
    args.targets,
    async (target) => {
      const opener = openers.get(target.number);
      if (!opener?.conversationId) return;
      if (
        target.commentBy !== undefined &&
        !sameLogin(
          target.commentBy,
          await args.loadGitHubLogin?.(opener.identityId),
        )
      ) {
        return;
      }
      await args.tasks.start({
        ...gitHubTaskWindow(
          `pull-request-action-sync:${`${target.repositoryFullName}#${target.number}`.toLowerCase()}`,
          args.nowMs,
        ),
        name: GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
        payload: {
          number: target.number,
          repositoryFullName: target.repositoryFullName,
          restarts: 0,
        },
      });
    },
  );
}

const syncTaskPayloadSchema = z
  .object({
    number: z.number().int().positive(),
    repositoryFullName: z.string().min(1),
    restarts: z.number().int().nonnegative(),
  })
  .strict();

const MAX_SYNC_TASK_RESTARTS = 3;

const RATE_LIMIT_RESET_MARGIN_SECONDS = 5;

const MAX_SYNC_TASK_DELAY_SECONDS = 55 * 60;

async function retryAfterFailure(
  env: GitHubInstallationEnv,
  target: GitHubPullRequestTarget,
  error: unknown,
): Promise<{ delaySeconds?: number } | undefined> {
  if (error instanceof GitHubGraphqlError) {
    if (
      !error.types.some(
        (type) => type === "RATE_LIMIT" || type === "RATE_LIMITED",
      )
    ) {
      return error.types.length === 0 ? {} : undefined;
    }
    const reset = await loadGraphqlRateLimitReset(
      env,
      target.repositoryFullName,
    ).catch(() => undefined);
    if (!reset) return {};
    const seconds = Math.ceil((reset.getTime() - Date.now()) / 1000);
    return {
      delaySeconds: Math.min(
        Math.max(seconds, 0) + RATE_LIMIT_RESET_MARGIN_SECONDS,
        MAX_SYNC_TASK_DELAY_SECONDS,
      ),
    };
  }
  return error instanceof GitHubRequestError && error.status >= 500
    ? {}
    : undefined;
}

export async function syncGitHubPullRequestActions(
  args: PullRequestActionSyncContext & {
    deliveryId: string;
    targets: GitHubPullRequestActionTarget[];
    tasks?: PluginTaskStarter | undefined;
  },
): Promise<GitHubPullRequestActionTarget[]> {
  const busy: GitHubPullRequestActionTarget[] = [];
  await pLimit(PULL_REQUEST_SYNC_CONCURRENCY).map(
    args.targets,
    async (target) => {
      try {
        if ((await syncOne(args, target)) === "busy") busy.push(target);
      } catch (error) {
        const metadata = {
          deliveryId: args.deliveryId,
          number: target.number,
          repository: target.repositoryFullName,
        };
        const retry = args.tasks
          ? await retryAfterFailure(args.env, target, error)
          : undefined;
        if (!args.tasks || !retry) {
          logFailOpenFailure(
            args.log,
            "GitHub pull request action failed",
            error,
            metadata,
          );
          return;
        }
        args.log?.warn(
          "GitHub pull request action failed; retrying in a task",
          {
            ...metadata,
            errorType: error instanceof Error ? error.name : "UnknownError",
          },
        );
        await startSyncTask(args.tasks, target, retry, 0);
      }
    },
  );
  return busy;
}

async function startSyncTask(
  tasks: PluginTaskStarter,
  target: GitHubPullRequestTarget,
  retry: { delaySeconds?: number },
  restarts: number,
): Promise<void> {
  const startsAt = Date.now() + (retry.delaySeconds ?? 0) * 1000;
  await tasks.start({
    ...retry,
    key: `pull-request-action-sync:${`${target.repositoryFullName}#${target.number}`.toLowerCase()}:${Math.floor(startsAt / 60_000)}:${restarts}`,
    name: GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
    payload: {
      number: target.number,
      repositoryFullName: target.repositoryFullName,
      restarts,
    },
  });
}

export function startedTaskSyncContext(
  ctx: PluginStartedTaskContext,
  options: {
    botEmail: string | undefined;
    env: Omit<GitHubInstallationEnv, "responses" | "tokens">;
  },
): PullRequestActionSyncContext {
  return {
    botEmail: options.botEmail,
    cache: ctx.cache,
    codeChanges: ctx.codeChanges,
    db: gitHubDbSchema.parse(ctx.db),
    env: { ...options.env, tokens: new Map() },
    findLinkedIdentityIds: async (logins) =>
      await ctx.users.findLinkedIdentityIds(logins),
    loadGitHubLogin: async (identityId) =>
      linkedGitHubLogin((await ctx.users.readIdentity(identityId))?.user),
    log: ctx.log,
    inboxItems: ctx.inboxItems,
    objectChanged: async (subject) =>
      await ctx.annotations.objectChanged(subject),
    state: ctx.state,
  };
}

export function githubPullRequestActionSyncTask(options: {
  botEmail: () => string | undefined;
  env: Omit<GitHubInstallationEnv, "responses" | "tokens">;
}): PluginStartedTaskDefinition<typeof syncTaskPayloadSchema> {
  return {
    payload: syncTaskPayloadSchema,
    async run(ctx) {
      const context = startedTaskSyncContext(ctx, {
        botEmail: options.botEmail(),
        env: options.env,
      });
      const { restarts } = ctx.payload;
      try {
        await syncOne(context, ctx.payload);
      } catch (error) {
        const retry = await retryAfterFailure(context.env, ctx.payload, error);
        if (
          retry?.delaySeconds === undefined ||
          restarts >= MAX_SYNC_TASK_RESTARTS
        ) {
          throw error;
        }
        ctx.log.warn(
          "GitHub pull request action sync task hit the rate limit",
          {
            number: ctx.payload.number,
            repository: ctx.payload.repositoryFullName,
            restarts,
          },
        );
        await startSyncTask(ctx.tasks, ctx.payload, retry, restarts + 1);
      }
    },
  };
}
