import type {
  EventInput,
  EventPublisher,
  PluginCache,
  PluginCodeChanges,
  PluginThreadChanges,
  PluginThreadInboxItems,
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

const CHECK_LIMIT = 10;

const MAX_PAGES = 5;

const CLAIM_MS = 5 * 60_000;

const UNKNOWN_RETRY_MS = 60_000;

const MAX_ATTEMPTS = 5;

const searchNodeSchema = z.union([
  z.object({
    baseRefName: z.string().min(1),
    headRefOid: z.string().min(1),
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

type ConflictInput = Conflict & {
  pushedAtMs?: number | undefined;
};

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
    return { data: { repository: { pullRequest: (await read).get(ref) } } };
  };
}

type ConflictArgs = Pick<
  CheckArgs,
  "codeChanges" | "db" | "events" | "inboxItems" | "loadStacks" | "log" | "now"
> & {
  loadHistory(ref: GitHubPullRequestRef): Promise<unknown>;
};

async function wantedConflictEvents(
  args: Pick<CheckArgs, "events">,
  input: Conflict,
): Promise<EventInput[] | undefined> {
  const events = gitHubMergeConflictEvents({
    ...input.ref,
    conflict: input.conflict,
  });
  return (await args.events.hasMatch?.(events)) ? events : undefined;
}

async function publishConflict(
  args: ConflictArgs,
  input: ConflictInput & { events: EventInput[] },
): Promise<void> {
  const allowed = await applyGitHubConflictPolicy({
    codeChanges: args.codeChanges,
    conflict: input.conflict,
    db: args.db,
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

export async function checkGitHubConflict(
  args: ConflictArgs,
  input: ConflictInput,
): Promise<void> {
  const events = await wantedConflictEvents(args, input);
  if (events) await publishConflict(args, { ...input, events });
}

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
    await publishConflict({ ...args, loadHistory }, input);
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
      threadChanges: args.threadChanges,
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
  cache: PluginCache;
  codeChanges: Pick<PluginCodeChanges, "list">;
  threadChanges: PluginThreadChanges;
  db: GitHubDb;
  events: EventPublisher;
  loadHistories(refs: GitHubPullRequestRef[]): Promise<unknown>;
  loadStacks: LoadGitHubPullRequestStacks;
  log: Pick<PluginLogger, "error" | "warn">;
  now: Date;
  inboxItems: PluginThreadInboxItems;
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
