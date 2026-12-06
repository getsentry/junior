/**
 * The daily reconcile of open Junior pull requests.
 *
 * Only `pull_request` webhooks change the lifecycle of a Junior pull request
 * in Junior's code index. When GitHub does not deliver a close, or its
 * handler fails, the code change stays open. Once a day for each repository,
 * the heartbeat reads the open code changes from GitHub with GraphQL, and
 * checks only their state. Each close goes through the webhook write path,
 * with its merged or closed_unmerged event. A pull request that is still
 * open gets its current title in the code index, from the same read. The
 * writes are guarded by `updatedAt`, so a replay cannot move a newer state
 * back.
 */
import type {
  EventPublisher,
  ObjectSubject,
  PluginCache,
  PluginConversationChanges,
  PluginConversationInboxItems,
  PluginCodeChanges,
  PluginLogger,
  PluginState,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubDb } from "../db/database.js";
import { gitHubPullRequestTerminalEvents } from "../webhooks/events.js";
import { closeGitHubConflictItem } from "../merge-conflict-checks/policy.js";
import { GITHUB_INBOX_SUBJECTS } from "../inbox-subjects.js";
import {
  GITHUB_PULL_REQUEST_CACHE,
  githubObjectCacheKey,
  type GitHubPullRequestFields,
} from "../object-cache.js";
import { GitHubRepositoryUnreachableError } from "../webhooks/installation-requests.js";
import {
  loadGitHubPullRequestPeople,
  withGitHubPullRequestPeople,
  type GitHubCommitPageLoader,
  type GitHubPullRequestTarget,
} from "../webhooks/pull-request-people.js";
import { normalizeGitHubPullRequestOutcome } from "../webhooks/pull-request-outcome.js";
import { applyGitHubPullRequestOutcome, githubCodeChange } from "./apply.js";

/**
 * Time between the reconciles of one repository. A code change with a newer
 * update waits, because its webhook can still arrive.
 */
const RECONCILE_MS = 24 * 60 * 60_000;

/** Repositories per heartbeat. */
const REPOSITORY_LIMIT = 1;

/**
 * Pull requests per GraphQL query. 100 is the GraphQL page size, which keeps
 * the query near one rate limit point and its response small. A repository
 * with more stale open pull requests uses more queries, so none waits for
 * others.
 */
const PULL_REQUESTS_PER_QUERY = 100;

const lifecycleSchema = z.object({
  assignees: z.object({
    nodes: z.array(z.object({ login: z.string().min(1) }).nullable()),
  }),
  // GraphQL omits the `[bot]` suffix that REST and webhooks give an app.
  author: z
    .object({ __typename: z.string(), login: z.string().min(1) })
    .nullable(),
  closedAt: z.string().nullable(),
  createdAt: z.string(),
  databaseId: z.number().int().positive(),
  headRefName: z.string(),
  isDraft: z.boolean(),
  merged: z.boolean(),
  mergedAt: z.string().nullable(),
  number: z.number().int().positive(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  title: z.string(),
  updatedAt: z.string(),
});

const lifecyclesResponseSchema = z.object({
  data: z.object({
    repository: z
      .object({
        databaseId: z.number().int().positive(),
        nameWithOwner: z.string().min(1),
      })
      // A deleted pull request is null.
      .catchall(lifecycleSchema.nullable()),
  }),
});

interface ReconcileArgs {
  botEmail?: string | undefined;
  cache: PluginCache;
  codeChanges: PluginCodeChanges;
  conversationChanges: PluginConversationChanges;
  db: GitHubDb;
  events: EventPublisher;
  /** Read the commits of one pull request, for the people of a merge. */
  loadCommitPages(
    target: GitHubPullRequestTarget,
  ): Promise<GitHubCommitPageLoader>;
  /**
   * Read the lifecycle of some pull requests with one GraphQL query. Throws
   * `GitHubRepositoryUnreachableError` when GitHub cannot reach the repository.
   */
  loadLifecycles(input: {
    numbers: number[];
    repositoryId: number;
  }): Promise<unknown>;
  log: Pick<PluginLogger, "error" | "warn">;
  nowMs: number;
  inboxItems: PluginConversationInboxItems;
  /** Marks the Conversations that annotate a changed object as changed. */
  objectChanged(subject: ObjectSubject): Promise<void>;
  state: PluginState;
}

/** Write a GraphQL lifecycle as the body of a `closed` webhook. */
function closedWebhookBody(
  repository: { databaseId: number; nameWithOwner: string },
  pullRequest: z.output<typeof lifecycleSchema>,
) {
  // GitHub shows a deleted account as `ghost`.
  const login = pullRequest.author?.login ?? "ghost";
  return {
    action: "closed",
    pull_request: {
      assignees: pullRequest.assignees.nodes.flatMap((assignee) =>
        assignee ? [{ login: assignee.login }] : [],
      ),
      closed_at: pullRequest.closedAt,
      created_at: pullRequest.createdAt,
      draft: pullRequest.isDraft,
      head: { ref: pullRequest.headRefName },
      id: pullRequest.databaseId,
      merged: pullRequest.merged,
      merged_at: pullRequest.mergedAt,
      number: pullRequest.number,
      title: pullRequest.title,
      updated_at: pullRequest.updatedAt,
      user: {
        login:
          pullRequest.author?.__typename === "Bot" ? `${login}[bot]` : login,
      },
    },
    repository: {
      full_name: repository.nameWithOwner,
      id: repository.databaseId,
    },
  };
}

async function reconcileRepository(
  args: ReconcileArgs,
  repositoryId: number,
  numbers: number[],
): Promise<void> {
  for (
    let start = 0;
    start < numbers.length;
    start += PULL_REQUESTS_PER_QUERY
  ) {
    const { databaseId, nameWithOwner, ...pullRequests } =
      lifecyclesResponseSchema.parse(
        // oxlint-disable-next-line no-await-in-loop -- The sweep sends one GitHub query at a time, under rate limits.
        await args.loadLifecycles({
          numbers: numbers.slice(start, start + PULL_REQUESTS_PER_QUERY),
          repositoryId,
        }),
      ).data.repository;
    for (const pullRequest of Object.values(pullRequests)) {
      if (!pullRequest) continue;
      // oxlint-disable-next-line no-await-in-loop -- The sweep reads GitHub for one pull request at a time, under rate limits.
      await reconcilePullRequest(
        args,
        { databaseId, nameWithOwner },
        pullRequest,
      );
    }
  }
}

/** Write the GitHub state of one stored pull request. */
async function reconcilePullRequest(
  args: ReconcileArgs,
  { databaseId, nameWithOwner }: { databaseId: number; nameWithOwner: string },
  pullRequest: z.output<typeof lifecycleSchema>,
): Promise<void> {
  if (pullRequest.state === "OPEN") {
    // No lifecycle webhook arrives for a title edit. Write it from this
    // read. No conversation ids keeps the linked ones.
    await args.codeChanges.record({
      ...githubCodeChange({
        candidateOwned: false,
        number: pullRequest.number,
        openedAt: new Date(pullRequest.createdAt),
        pullRequestId: String(pullRequest.databaseId),
        repositoryFullName: nameWithOwner,
        repositoryId: String(databaseId),
        state: "open",
        title: pullRequest.title,
        updatedAt: new Date(pullRequest.updatedAt),
      }),
      draft: pullRequest.isDraft,
    });
    return;
  }
  const body = closedWebhookBody({ databaseId, nameWithOwner }, pullRequest);
  const outcome = normalizeGitHubPullRequestOutcome({
    body,
    botEmail: args.botEmail,
  });
  if (!outcome) return;
  // Publish before the write. When the publish fails, the change stays open
  // and the next reconcile tries again. The events have the key of the
  // webhook events for this close, so a Watch gets the close once.
  // Like the webhook, a merge names the people involved.
  const events = await withGitHubPullRequestPeople({
    body,
    deliveryId: "reconcile",
    events: gitHubPullRequestTerminalEvents(body),
    hasMatch: args.events.hasMatch,
    load: async (target) =>
      await loadGitHubPullRequestPeople({
        logins: target.logins,
        loadPage: await args.loadCommitPages(target),
      }),
    log: args.log,
  });
  for (const event of events) {
    // oxlint-disable-next-line no-await-in-loop -- Publish in delivery order, so watchers see events in the order they happened.
    await args.events.publish({ ...event, objectType: "code_change" });
  }
  // No webhook closed the merge conflict item either. Like the
  // publish, a failed close keeps the change open for the next reconcile.
  await closeGitHubConflictItem({
    db: args.db,
    pullRequestId: String(pullRequest.databaseId),
    ref: { number: pullRequest.number, repositoryFullName: nameWithOwner },
    inboxItems: args.inboxItems,
    ...(pullRequest.merged
      ? { reason: "The pull request merged.", status: "done" }
      : {
          reason: "The pull request closed without merging.",
          status: "dismissed",
        }),
  });
  await closeCachedPullRequest(args, nameWithOwner, pullRequest);
  await applyGitHubPullRequestOutcome({
    codeChanges: args.codeChanges,
    conversationChanges: args.conversationChanges,
    db: args.db,
    log: args.log,
    outcome,
  });
}

/**
 * No webhook refreshed the card's cache entry either. Mark a cached entry
 * closed, as the webhook does, and have open pages read the card again.
 */
async function closeCachedPullRequest(
  args: ReconcileArgs,
  nameWithOwner: string,
  pullRequest: z.output<typeof lifecycleSchema>,
): Promise<void> {
  await args.cache.update<GitHubPullRequestFields | null>(
    githubObjectCacheKey("pulls", nameWithOwner, pullRequest.number),
    (current) =>
      current
        ? {
            ...GITHUB_PULL_REQUEST_CACHE,
            value: {
              ...current,
              merged: pullRequest.merged,
              state: "closed",
              updated_at: pullRequest.updatedAt,
            },
          }
        : undefined,
  );
  await args.objectChanged({
    id: String(pullRequest.databaseId),
    kind: GITHUB_INBOX_SUBJECTS.pullRequest,
  });
}

/**
 * Reconcile the next repository that has open Junior pull requests and was
 * not reconciled in the last day.
 */
export async function reconcileGitHubPullRequests(
  args: ReconcileArgs,
): Promise<void> {
  // Group by the repository id, which a rename does not change.
  const repositories = new Map<string, { name: string; numbers: number[] }>();
  for (const change of await args.codeChanges.list({
    state: "open",
    updatedBefore: new Date(args.nowMs - RECONCILE_MS),
  })) {
    const repository = repositories.get(change.repository.providerId) ?? {
      name: change.repository.name,
      numbers: [],
    };
    repository.numbers.push(change.number);
    repositories.set(change.repository.providerId, repository);
  }
  let reconciled = 0;
  for (const [
    repositoryId,
    { name: repositoryFullName, numbers },
  ] of repositories) {
    if (reconciled >= REPOSITORY_LIMIT) break;
    // Claim before the GitHub reads. A failed reconcile, such as one that
    // GitHub rate limits, runs again when the claim ends.
    // oxlint-disable-next-line no-await-in-loop -- Claim and reconcile one repository at a time, up to REPOSITORY_LIMIT.
    const claimed = await args.state.setIfNotExists(
      `pull-request-reconcile:${repositoryId}`,
      args.nowMs,
      RECONCILE_MS,
    );
    if (!claimed) continue;
    reconciled += 1;
    try {
      // oxlint-disable-next-line no-await-in-loop -- Claim and reconcile one repository at a time, up to REPOSITORY_LIMIT.
      await reconcileRepository(args, Number(repositoryId), numbers);
    } catch (error) {
      if (error instanceof GitHubRepositoryUnreachableError) {
        // The repository is gone, or the installation lost it. The code
        // changes stay open, and the check tries again the next day.
        args.log.warn("GitHub pull request reconcile skipped a repository", {
          repository: repositoryFullName,
          repositoryId,
        });
      } else {
        args.log.error(
          "GitHub pull request reconcile failed",
          {
            errorType: error instanceof Error ? error.name : "UnknownError",
            repository: repositoryFullName,
          },
          error,
        );
      }
    }
  }
}
