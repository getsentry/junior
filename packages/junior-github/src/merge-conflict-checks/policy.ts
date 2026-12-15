import {
  MAX_CONVERSATION_CHANGES,
  type EventInput,
  type PluginCodeChanges,
  type PluginThreadChanges,
  type PluginThreadInboxItems,
  type PluginInboxItemRecord,
  type PluginLogger,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import * as z from "zod";
import type { GitHubDb } from "../db/database.js";
import {
  type GitHubConflictFix,
  juniorGitHubPullRequests,
} from "../db/schema.js";
import { findGitHubPullRequest } from "../pull-request-outcomes/store.js";
import {
  findGitHubPullRequestConversation,
  type GitHubPullRequestOpener,
  listGitHubPullRequestOpeners,
  recordGitHubPullRequestOpenerId,
} from "../pull-request-requesters/store.js";
import {
  GITHUB_CONFLICT_RESUME,
  GITHUB_INBOX_SUBJECTS,
  pullRequestSubject,
} from "../inbox-subjects.js";
import { logFailOpenFailure } from "../webhooks/fail-open-log.js";
import type {
  GitHubMergeConflict,
  GitHubPullRequestRef,
} from "../webhooks/merge-conflict.js";

const DAY_MS = 24 * 60 * 60_000;

const ACTIVE_MS = 2 * DAY_MS;

const FIX_INTERVAL_MS = DAY_MS;

const MAX_FIXES = 3;

const actorSchema = z.object({ __typename: z.string() }).nullable();

const timelineItemSchema = z.union([
  z.object({
    __typename: z.literal("PullRequestCommit"),
    commit: z.object({
      author: z
        .object({ user: z.object({ login: z.string() }).nullable() })
        .nullable(),
      committedDate: z.string(),
    }),
  }),
  z.object({
    __typename: z.literal("PullRequestReview"),
    author: actorSchema,
    submittedAt: z.string().nullable(),
  }),
  z.object({
    __typename: z.literal("IssueComment"),
    author: actorSchema,
    createdAt: z.string(),
  }),
  z.object({
    __typename: z.enum([
      "AutomaticBaseChangeSucceededEvent",
      "BaseRefChangedEvent",
      "HeadRefForcePushedEvent",
    ]),
    actor: actorSchema,
    createdAt: z.string(),
  }),
]);

const historyResponseSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        baseChanges: z.object({
          nodes: z.array(timelineItemSchema.nullable()),
        }),
        createdAt: z.string(),
        discussion: z.object({
          nodes: z.array(timelineItemSchema.nullable()),
        }),
        pushes: z.object({
          nodes: z.array(timelineItemSchema.nullable()),
        }),
        reviewDecision: z.string().nullable(),
      }),
    }),
  }),
});

interface GitHubConflictHistory {
  activeAtMs: number;
  approved: boolean;
}

function parseGitHubConflictHistory(response: unknown): GitHubConflictHistory {
  const pullRequest =
    historyResponseSchema.parse(response).data.repository.pullRequest;
  let activeAtMs = Date.parse(pullRequest.createdAt);
  const record = (bot: boolean, at: string | null) => {
    if (!bot && at) activeAtMs = Math.max(activeAtMs, Date.parse(at));
  };
  for (const item of [
    ...pullRequest.pushes.nodes,
    ...pullRequest.discussion.nodes,
    ...pullRequest.baseChanges.nodes,
  ]) {
    if (!item) continue;
    switch (item.__typename) {
      case "PullRequestCommit":
        record(
          item.commit.author?.user?.login?.endsWith("[bot]") === true,
          item.commit.committedDate,
        );
        break;
      case "AutomaticBaseChangeSucceededEvent":
      case "BaseRefChangedEvent":
      case "HeadRefForcePushedEvent":
        record(item.actor?.__typename === "Bot", item.createdAt);
        break;
      case "PullRequestReview":
        record(item.author?.__typename === "Bot", item.submittedAt);
        break;
      case "IssueComment":
        record(item.author?.__typename === "Bot", item.createdAt);
        break;
    }
  }
  return {
    activeAtMs,
    approved: pullRequest.reviewDecision === "APPROVED",
  };
}

export function withGitHubConflictFix(
  fixes: GitHubConflictFix[],
  fix: GitHubConflictFix,
): GitHubConflictFix[] {
  return [...fixes.filter(({ headSha }) => headSha !== fix.headSha), fix].slice(
    -MAX_FIXES,
  );
}

export interface GitHubConflictAsks {
  holds: boolean;
  resume?: { atMs: number; itemId: string };
  resuming: boolean;
}

const RESUMING_MS = 5 * 60_000;

export function gitHubConflictAsks(
  items: PluginInboxItemRecord[],
  fixes: GitHubConflictFix[],
  nowMs: number,
): GitHubConflictAsks {
  const [latest] = items;
  const holds = latest?.status === "open" || latest?.status === "dismissed";
  const resuming =
    latest?.action === GITHUB_CONFLICT_RESUME &&
    nowMs - (latest.closedAtMs ?? 0) < RESUMING_MS &&
    !fixes.some(({ itemId }) => itemId === latest.id);
  const fix = [...fixes].reverse().find(({ itemId }) => itemId);
  const resumed = items.some(
    (item) => item.id === fix?.itemId && item.action === GITHUB_CONFLICT_RESUME,
  );
  return fix?.itemId && resumed
    ? { holds, resume: { atMs: fix.atMs, itemId: fix.itemId }, resuming }
    : { holds, resuming };
}

type GitHubConflictAction = "ask" | "fix" | "retry" | "skip";

function gitHubConflictAction(input: {
  asks: GitHubConflictAsks;
  fixes: GitHubConflictFix[];
  headSha: string;
  history: GitHubConflictHistory;
  nowMs: number;
  pushedAtMs: number | undefined;
}): GitHubConflictAction {
  const { asks, fixes, nowMs } = input;
  const { approved } = input.history;
  const resumedAtMs = asks.resume?.atMs ?? 0;
  const activeAtMs = Math.max(input.history.activeAtMs, resumedAtMs);
  const workedAtMs = Math.max(activeAtMs, input.pushedAtMs ?? 0);
  if (nowMs - workedAtMs > ACTIVE_MS && !approved) return "skip";
  const started = fixes.find(({ headSha }) => headSha === input.headSha);
  if (started) {
    if (nowMs - started.atMs >= FIX_INTERVAL_MS) {
      return asks.holds ? "skip" : "ask";
    }
    return started.itemId === undefined ? "retry" : "skip";
  }
  if (fixes.filter(({ atMs }) => atMs >= activeAtMs).length >= MAX_FIXES) {
    return "skip";
  }
  const fixedAtMs = Math.max(resumedAtMs, ...fixes.map(({ atMs }) => atMs));
  return !approved && nowMs - fixedAtMs < FIX_INTERVAL_MS ? "skip" : "fix";
}

async function addUnlandedItem(args: {
  conflict: GitHubMergeConflict;
  db: GitHubDb;
  opener: GitHubPullRequestOpener & { conversationId: string };
  pullRequestId: string;
  ref: GitHubPullRequestRef;
  inboxItems: PluginThreadInboxItems;
}): Promise<void> {
  const { conflict, opener, ref } = args;
  if (!opener.pullRequestId) {
    await recordGitHubPullRequestOpenerId(args.db, {
      conversationId: opener.conversationId,
      number: ref.number,
      pullRequestId: args.pullRequestId,
      repositoryFullName: ref.repositoryFullName,
    });
  }
  await args.inboxItems.forThread(opener.conversationId).upsert({
    askedIdentityIds: [opener.identityId],
    assigneeIdentityIds: [opener.identityId],
    body: `#${ref.number} conflicts with \`${conflict.baseBranch}\`, and the last fix did not land. Keep fixing tries again. Dismiss stops these asks for this pull request.`,
    subject: pullRequestSubject(
      GITHUB_INBOX_SUBJECTS.mergeConflict,
      args.pullRequestId,
    ),
  });
}

export async function applyGitHubConflictPolicy(args: {
  codeChanges: Pick<PluginCodeChanges, "list">;
  conflict: GitHubMergeConflict;
  db: GitHubDb;
  events: EventInput[];
  loadHistory(ref: GitHubPullRequestRef): Promise<unknown>;
  log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  now: Date;
  pushedAtMs?: number | undefined;
  ref: GitHubPullRequestRef;
  inboxItems: PluginThreadInboxItems;
}): Promise<EventInput[]> {
  const change = await findGitHubPullRequest(args.codeChanges, args.ref);
  if (change?.state !== "open") return args.events;
  const t = juniorGitHubPullRequests;
  const pullRequest = eq(t.pullRequestId, change.providerId);
  const [row] = await args.db
    .select({ fixes: t.conflictFixes })
    .from(t)
    .where(pullRequest)
    .limit(1);
  if (!row) return args.events;
  const opener = (
    await listGitHubPullRequestOpeners(args.db, {
      numbers: [args.ref.number],
      repositoryFullName: args.ref.repositoryFullName,
    })
  ).get(args.ref.number);
  const conversationId =
    opener?.conversationId ??
    (await findGitHubPullRequestConversation(args.db, change.providerId));
  const items = conversationId
    ? await args.inboxItems
        .forThread(conversationId)
        .history(
          pullRequestSubject(
            GITHUB_INBOX_SUBJECTS.mergeConflict,
            change.providerId,
          ),
        )
    : [];
  const nowMs = args.now.getTime();
  const asks = gitHubConflictAsks(items, row.fixes, nowMs);
  if (asks.resuming) return [];
  const action = gitHubConflictAction({
    asks,
    fixes: row.fixes,
    headSha: args.conflict.headSha,
    history: parseGitHubConflictHistory(await args.loadHistory(args.ref)),
    nowMs,
    pushedAtMs: args.pushedAtMs,
  });
  if (action === "skip") return [];
  if (action === "retry") return args.events;
  if (action === "fix") {
    await args.db
      .update(t)
      .set({
        conflictFixes: withGitHubConflictFix(row.fixes, {
          atMs: nowMs,
          headSha: args.conflict.headSha,
        }),
      })
      .where(pullRequest);
    return args.events;
  }
  if (!opener?.conversationId) return [];
  try {
    await addUnlandedItem({
      ...args,
      opener: { ...opener, conversationId: opener.conversationId },
      pullRequestId: change.providerId,
    });
  } catch (error) {
    logFailOpenFailure(args.log, "GitHub merge conflict item failed", error, {
      number: args.ref.number,
      repository: args.ref.repositoryFullName,
    });
  }
  return [];
}

export const GITHUB_CONFLICT_GONE_REASON =
  "The pull request no longer has merge conflicts.";

export async function closeGitHubConflictItem(args: {
  db: GitHubDb;
  pullRequestId: string;
  reason: string;
  ref: GitHubPullRequestRef;
  inboxItems: PluginThreadInboxItems;
  status: "done" | "dismissed";
}): Promise<void> {
  const { ref } = args;
  const opener = (
    await listGitHubPullRequestOpeners(args.db, {
      numbers: [ref.number],
      repositoryFullName: ref.repositoryFullName,
    })
  ).get(ref.number);
  if (!opener?.conversationId) return;
  await args.inboxItems.forThread(opener.conversationId).close({
    subject: pullRequestSubject(
      GITHUB_INBOX_SUBJECTS.mergeConflict,
      args.pullRequestId,
    ),
    reason: args.reason,
    status: args.status,
  });
}

export async function closeGitHubConflictItems(args: {
  codeChanges: Pick<PluginCodeChanges, "list">;
  threadChanges: PluginThreadChanges;
  db: GitHubDb;
  log?: Pick<PluginLogger, "error" | "warn">;
  numbers: number[];
  reason: string;
  repositoryFullName: string;
  status: "done" | "dismissed";
}): Promise<void> {
  if (args.numbers.length === 0) return;
  const { numbers, repositoryFullName } = args;
  const [openers, changes] = await Promise.all([
    listGitHubPullRequestOpeners(args.db, { numbers, repositoryFullName }),
    args.codeChanges.list({
      repository: { name: repositoryFullName, numbers },
    }),
  ]);
  const pullRequestIds = new Map(
    changes.map((change) => [change.number, change.providerId]),
  );
  const entries = [...openers].flatMap(([number, { conversationId }]) => {
    const pullRequestId = pullRequestIds.get(number);
    return conversationId && pullRequestId
      ? [
          {
            close: {
              reason: args.reason,
              status: args.status,
              subject: pullRequestSubject(
                GITHUB_INBOX_SUBJECTS.mergeConflict,
                pullRequestId,
              ),
            },
            threadId: conversationId,
          },
        ]
      : [];
  });
  for (
    let start = 0;
    start < entries.length;
    start += MAX_CONVERSATION_CHANGES
  ) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- Batches write one at a time.
      await args.threadChanges.apply({
        inboxItems: entries.slice(start, start + MAX_CONVERSATION_CHANGES),
      });
    } catch (error) {
      logFailOpenFailure(
        args.log,
        "GitHub merge conflict item close failed",
        error,
        { repository: repositoryFullName },
      );
    }
  }
}
