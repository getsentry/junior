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
import pLimit from "p-limit";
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
  gitHubConflictResolvedEvents,
  hasGitHubConflictMark,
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

const MATCH_CALLS = 10;

const CLAIM_MS = 5 * 60_000;

const UNKNOWN_RETRY_MS = 60_000;

const MAX_ATTEMPTS = 5;

const pullRequestSchema = z.object({
  baseRefName: z.string().min(1),
  headRefOid: z.string().min(1),
  mergeable: z.enum(["CONFLICTING", "MERGEABLE", "UNKNOWN"]),
  number: z.number().int().positive(),
  state: z.string(),
  url: z.string().min(1),
});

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

async function wantedPullRequests(
  args: CheckArgs,
  repositoryFullName: string,
): Promise<Array<{ ref: GitHubPullRequestRef; watched: boolean }>> {
  const changes = await args.codeChanges.list({
    repository: { name: repositoryFullName },
    state: "open",
  });
  const wanted = await pLimit(MATCH_CALLS).map(changes, async (change) => {
    const ref = { number: change.number, repositoryFullName };
    const [watched, marked] = await Promise.all([
      args.events.hasMatch?.([
        ...gitHubMergeConflictEvents(ref),
        ...gitHubConflictResolvedEvents(ref, ""),
      ]) ?? false,
      hasGitHubConflictMark(args.state, ref),
    ]);
    return watched || marked ? [{ ref, watched }] : [];
  });
  return wanted
    .flat()
    .sort((left, right) => left.ref.number - right.ref.number);
}

async function checkRepository(
  args: CheckArgs,
  repositoryFullName: string,
): Promise<boolean> {
  let unknown = false;
  for (const chunk of pullRequestChunks(
    await wantedPullRequests(args, repositoryFullName),
  )) {
    const nodes = aliasedPullRequests(
      // oxlint-disable-next-line no-await-in-loop -- One query at a time, under GitHub rate limits.
      await args.loadPullRequests(chunk.map(({ ref }) => ref)),
      chunk.length,
      pullRequestSchema,
    );
    const mergeable: number[] = [];
    const conflicts: Conflict[] = [];
    for (const [index, { ref, watched }] of chunk.entries()) {
      const node = nodes[index];
      if (node?.state !== "OPEN") continue;
      if (node.mergeable === "UNKNOWN") {
        unknown ||= watched;
      } else {
        // oxlint-disable-next-line no-await-in-loop -- One entry write per pull request with a known merge state.
        await writeGitHubCachedMergeable(args.cache, ref, {
          headSha: node.headRefOid,
          mergeable: node.mergeable === "MERGEABLE",
        });
      }
      if (node.mergeable === "MERGEABLE") {
        mergeable.push(ref.number);
        // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
        await publishGitHubConflictResolved({
          events: args.events,
          headSha: node.headRefOid,
          ref,
          state: args.state,
        });
      }
      if (node.mergeable !== "CONFLICTING" || !watched) continue;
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
    // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
    await checkConflicts(args, conflicts);
    // oxlint-disable-next-line no-await-in-loop -- Close after the conflicts of the same read.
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
  loadPullRequests(refs: GitHubPullRequestRef[]): Promise<unknown>;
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
  const checks: GitHubConflictCheck[] = [];
  for (const repositoryFullName of await listGitHubRepositoriesWithOpenPullRequests(
    args.codeChanges,
  )) {
    if (checks.length >= CHECK_LIMIT) break;
    // oxlint-disable-next-line no-await-in-loop -- Claim repositories one at a time, up to CHECK_LIMIT.
    const check = await claimGitHubConflictCheck({
      claimedUntilMs: nowMs + CLAIM_MS,
      nowMs,
      repositoryFullName,
      state: args.state,
    });
    if (check) checks.push(check);
  }
  await Promise.all(
    checks
      .slice(0, CHECK_LIMIT)
      .map(async (check) => await runCheck(args, check)),
  );
}
