/**
 * The heartbeat part of merge conflict checks. For each due repository, a
 * GraphQL search reads the open Junior pull requests with their
 * mergeability. Only a conflicted Junior pull request also reads its
 * history, in one query per search page. Only a conflict that a Watch or
 * event automation wants, and that `policy.ts` allows, publishes
 * `pull_request.merge_conflict`. No agent runs for the check.
 */
import type {
  EventInput,
  EventPublisher,
  PluginCache,
  PluginCodeChanges,
  PluginConversationChanges,
  PluginConversationInboxItems,
  PluginLogger,
  PluginState,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubDb } from "../db/database.js";
import {
  gitHubMergeConflictEvents,
  type GitHubMergeConflict,
  type GitHubPullRequestRef,
  type LoadGitHubPullRequestStacks,
  withGitHubConflictStack,
} from "../webhooks/merge-conflict.js";
import {
  applyGitHubConflictPolicy,
  closeGitHubConflictItems,
  GITHUB_CONFLICT_GONE_REASON,
} from "./policy.js";
import { writeGitHubCachedMergeable } from "../object-cache.js";
import {
  aliasedPullRequests,
  pullRequestChunks,
} from "../pull-request-graphql.js";
import {
  markGitHubConflict,
  publishGitHubConflictResolved,
} from "./resolved.js";
import {
  claimGitHubConflictCheck,
  listGitHubRepositoriesWithOpenPullRequests,
  settleGitHubConflictCheck,
  type GitHubConflictCheck,
} from "./store.js";

/** Repositories per heartbeat. */
const CHECK_LIMIT = 10;

/** Search pages per check, at 100 pull requests per page. */
const MAX_PAGES = 5;

/** A claimed check that stops without an end runs again after this time. */
const CLAIM_MS = 5 * 60_000;

/** Time to wait for GitHub to calculate mergeability. */
const UNKNOWN_RETRY_MS = 60_000;

/**
 * Attempts before a check stops. An unknown answer or a failed read uses
 * one attempt. A new push starts the count again.
 */
const MAX_ATTEMPTS = 5;

/** One search result. A result that is not a pull request has no fields. */
const searchNodeSchema = z.union([
  z.object({
    baseRefName: z.string().min(1),
    headRefOid: z.string().min(1),
    isDraft: z.boolean(),
    mergeable: z.enum(["CONFLICTING", "MERGEABLE", "UNKNOWN"]),
    number: z.number().int().positive(),
    state: z.string(),
    url: z.string().min(1),
  }),
  z.object({}).strict(),
]);

const searchResponseSchema = z.object({
  data: z.object({
    search: z.object({
      nodes: z.array(searchNodeSchema.nullable()),
      pageInfo: z.object({
        endCursor: z.string().nullable(),
        hasNextPage: z.boolean(),
      }),
    }),
  }),
});

type SearchOpenPullRequests = (input: {
  after?: string | undefined;
  repositoryFullName: string;
}) => Promise<unknown>;

interface Conflict {
  conflict: GitHubMergeConflict;
  ref: GitHubPullRequestRef;
}

/** A conflict with what the policy needs about the pull request. */
type ConflictInput = Conflict & {
  draft: boolean;
  /** When Junior's own push left the conflict, as in the patch. */
  pushedAtMs?: number | undefined;
};

/**
 * Return a `loadHistory` that reads the histories of all `refs` in aliased
 * queries when the policy first asks for one.
 */
function batchedHistories(
  args: CheckArgs,
  refs: GitHubPullRequestRef[],
): (ref: GitHubPullRequestRef) => Promise<unknown> {
  let read: Promise<Map<GitHubPullRequestRef, unknown>> | undefined;
  const readAll = async () => {
    const histories = new Map<GitHubPullRequestRef, unknown>();
    for (const chunk of pullRequestChunks(refs)) {
      const pullRequests = aliasedPullRequests(
        // oxlint-disable-next-line no-await-in-loop -- One query at a time, under GitHub rate limits.
        await args.loadHistories(chunk),
        chunk.length,
        z.unknown(),
      );
      for (const [index, ref] of chunk.entries()) {
        histories.set(ref, pullRequests[index]);
      }
    }
    return histories;
  };
  return async (ref) => {
    read ??= readAll();
    // The policy reads the answer of the one pull request query.
    return { data: { repository: { pullRequest: (await read).get(ref) } } };
  };
}

/** The arguments of one conflict check. */
type ConflictArgs = Pick<
  CheckArgs,
  "codeChanges" | "db" | "events" | "inboxItems" | "loadStacks" | "log" | "now"
> & {
  /** Read the pull request's `PULL_REQUEST_CONFLICT_HISTORY` from GitHub. */
  loadHistory(ref: GitHubPullRequestRef): Promise<unknown>;
};

/** Return a conflict's events when a Watch or event automation wants them. */
async function wantedConflictEvents(
  args: Pick<CheckArgs, "events">,
  input: Conflict,
): Promise<EventInput[] | undefined> {
  const events = gitHubMergeConflictEvents({
    ...input.ref,
    conflict: input.conflict,
  });
  // Conflict events match only `repo` and `pullRequest`.
  return (await args.events.hasMatch?.(events)) ? events : undefined;
}

/**
 * Apply the conflict policy to one wanted conflict and publish its events,
 * with its stack.
 */
async function publishConflict(
  args: ConflictArgs,
  input: ConflictInput & { events: EventInput[] },
): Promise<void> {
  const allowed = await applyGitHubConflictPolicy({
    codeChanges: args.codeChanges,
    conflict: input.conflict,
    db: args.db,
    draft: input.draft,
    events: input.events,
    loadHistory: args.loadHistory,
    log: args.log,
    now: args.now,
    pushedAtMs: input.pushedAtMs,
    ref: input.ref,
    inboxItems: args.inboxItems,
  });
  for (const event of await withGitHubConflictStack(allowed, {
    loadStacks: args.loadStacks,
    log: args.log,
    ref: input.ref,
  })) {
    // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
    await args.events.publish(event);
  }
}

/**
 * Apply the conflict policy to one conflicted pull request and publish its
 * events, when a Watch or event automation wants them. The heartbeat and the
 * pull request patch (`pull-request-patches.ts`) both read merge state.
 */
export async function checkGitHubConflict(
  args: ConflictArgs,
  input: ConflictInput,
): Promise<void> {
  const events = await wantedConflictEvents(args, input);
  if (events) await publishConflict(args, { ...input, events });
}

/** Apply the conflict policy to a search page's conflicts, and publish. */
async function checkConflicts(
  args: CheckArgs,
  conflicts: Conflict[],
): Promise<void> {
  const wanted: Array<Conflict & { events: EventInput[] }> = [];
  for (const input of conflicts) {
    // oxlint-disable-next-line no-await-in-loop -- One match read per conflicted pull request.
    const events = await wantedConflictEvents(args, input);
    if (events) wanted.push({ ...input, events });
  }
  const loadHistory = batchedHistories(
    args,
    wanted.map((input) => input.ref),
  );
  for (const input of wanted) {
    // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
    await publishConflict({ ...args, loadHistory }, { ...input, draft: false });
  }
}

async function checkRepository(
  args: CheckArgs,
  repositoryFullName: string,
): Promise<boolean> {
  let unknown = false;
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { search } = searchResponseSchema.parse(
      // oxlint-disable-next-line no-await-in-loop -- Each page needs the cursor from the page before.
      await args.search({ after, repositoryFullName }),
    ).data;
    const mergeable: number[] = [];
    const conflicts: Conflict[] = [];
    for (const node of search.nodes) {
      if (!node || !("number" in node) || node.state !== "OPEN") continue;
      const ref = { number: node.number, repositoryFullName };
      if (node.mergeable === "UNKNOWN") {
        unknown = true;
      } else {
        // oxlint-disable-next-line no-await-in-loop -- One entry write per pull request with a known merge state.
        await writeGitHubCachedMergeable(args.cache, ref, {
          headSha: node.headRefOid,
          mergeable: node.mergeable === "MERGEABLE",
        });
      }
      if (node.mergeable === "MERGEABLE") {
        mergeable.push(node.number);
        // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
        await publishGitHubConflictResolved({
          events: args.events,
          headSha: node.headRefOid,
          ref,
          state: args.state,
        });
      }
      if (node.mergeable !== "CONFLICTING") continue;
      // oxlint-disable-next-line no-await-in-loop -- One state write per conflicted pull request.
      await markGitHubConflict(args.state, ref);
      // The policy publishes nothing for a draft.
      if (node.isDraft) continue;
      conflicts.push({
        conflict: {
          baseBranch: node.baseRefName,
          headSha: node.headRefOid,
          url: node.url,
        },
        ref,
      });
    }
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the cursor from the page before.
    await checkConflicts(args, conflicts);
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the cursor from the page before.
    await closeGitHubConflictItems({
      codeChanges: args.codeChanges,
      conversationChanges: args.conversationChanges,
      db: args.db,
      log: args.log,
      numbers: mergeable,
      reason: GITHUB_CONFLICT_GONE_REASON,
      repositoryFullName,
      status: "done",
    });
    if (!search.pageInfo.hasNextPage || !search.pageInfo.endCursor) break;
    after = search.pageInfo.endCursor;
  }
  return unknown;
}

interface CheckArgs {
  /** The plugin cache, whose entries take the merge state that a check reads. */
  cache: PluginCache;
  codeChanges: Pick<PluginCodeChanges, "list">;
  conversationChanges: PluginConversationChanges;
  db: GitHubDb;
  events: EventPublisher;
  /** Read the histories of pull requests in one aliased query. */
  loadHistories(refs: GitHubPullRequestRef[]): Promise<unknown>;
  loadStacks: LoadGitHubPullRequestStacks;
  log: Pick<PluginLogger, "error" | "warn">;
  now: Date;
  inboxItems: PluginConversationInboxItems;
  search: SearchOpenPullRequests;
  state: PluginState;
}

async function runCheck(
  args: CheckArgs,
  check: GitHubConflictCheck,
): Promise<void> {
  let unknown: boolean;
  try {
    unknown = await checkRepository(args, check.repositoryFullName);
  } catch (error) {
    args.log.error(
      "GitHub merge conflict check failed",
      {
        attempts: check.attempts,
        errorType: error instanceof Error ? error.name : "UnknownError",
        repository: check.repositoryFullName,
      },
      error,
    );
    // Keep the claim, so the check runs again when the claim ends.
    if (check.attempts >= MAX_ATTEMPTS) {
      await settleGitHubConflictCheck(args.state, check);
    }
    return;
  }
  await settleGitHubConflictCheck(
    args.state,
    check,
    unknown && check.attempts < MAX_ATTEMPTS
      ? args.now.getTime() + UNKNOWN_RETRY_MS
      : undefined,
  );
}

/**
 * Run the merge conflict checks that are due. Only a repository with open
 * Junior pull requests can have a check.
 */
export async function runGitHubConflictChecks(args: CheckArgs): Promise<void> {
  const nowMs = args.now.getTime();
  let checked = 0;
  for (const repositoryFullName of await listGitHubRepositoriesWithOpenPullRequests(
    args.codeChanges,
  )) {
    if (checked >= CHECK_LIMIT) break;
    // oxlint-disable-next-line no-await-in-loop -- Claim and check one repository at a time, up to CHECK_LIMIT.
    const check = await claimGitHubConflictCheck({
      claimedUntilMs: nowMs + CLAIM_MS,
      nowMs,
      repositoryFullName,
      state: args.state,
    });
    if (!check) continue;
    checked += 1;
    // oxlint-disable-next-line no-await-in-loop -- Claim and check one repository at a time, up to CHECK_LIMIT.
    await runCheck(args, check);
  }
}
