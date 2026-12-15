import type {
  EventPublisher,
  PluginThreadWatches,
  PluginLogger,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { GitHubDb } from "../db/database.js";
import { juniorGitHubPullRequests } from "../db/schema.js";
import {
  gitHubPullRequestCreateWatch,
  gitHubPullRequestSubscribable,
  type GitHubPullRequestSubscriptionConfig,
} from "../events/pull-request.js";
import { withGitHubConflictFix } from "./policy.js";
import {
  gitHubMergeConflictEvents,
  gitHubPullRequestMergeSchema,
  type GitHubPullRequestRef,
  type LoadGitHubPullRequestStacks,
  withGitHubConflictStack,
} from "../webhooks/merge-conflict.js";

export async function resumeGitHubConflictFixes(args: {
  db: GitHubDb;
  events: EventPublisher;
  itemId: string;
  loadPullRequest(ref: GitHubPullRequestRef): Promise<unknown>;
  loadStacks: LoadGitHubPullRequestStacks;
  log: Pick<PluginLogger, "error" | "warn">;
  nowMs: number;
  pullRequestId: string;
  ref: GitHubPullRequestRef;
  subscription: GitHubPullRequestSubscriptionConfig | undefined;
  watches: PluginThreadWatches;
}): Promise<void> {
  const t = juniorGitHubPullRequests;
  const pullRequest = eq(t.pullRequestId, args.pullRequestId);
  const [row] = await args.db
    .select({ fixes: t.conflictFixes })
    .from(t)
    .where(pullRequest);
  if (!row) return;
  const loaded = gitHubPullRequestMergeSchema.parse(
    await args.loadPullRequest(args.ref),
  );
  if (loaded.state !== "open" || loaded.mergeable === true) return;
  const events = gitHubMergeConflictEvents({
    ...args.ref,
    conflict: {
      baseBranch: loaded.base.ref,
      headSha: loaded.head.sha,
      ...(loaded.html_url ? { url: loaded.html_url } : undefined),
    },
  }).map((event) => ({
    ...event,
    eventKey: `${event.eventKey}:resume:${args.itemId}`,
  }));
  const resource = gitHubPullRequestSubscribable({
    canSubscribe: args.watches.canSubscribe,
    number: args.ref.number,
    repo: args.ref.repositoryFullName,
  });
  if (
    args.subscription &&
    resource &&
    !(await args.watches.watching({
      eventType: "pull_request.merge_conflict",
      identifier: resource.identifier,
    }))
  ) {
    await args.watches.subscribe({
      ...gitHubPullRequestCreateWatch(args.subscription, { draft: false }),
      resource,
    });
  }
  for (const event of await withGitHubConflictStack(events, {
    loadStacks: args.loadStacks,
    log: args.log,
    ref: args.ref,
  })) {
    // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
    await args.events.publish(event);
  }
  await args.db
    .update(t)
    .set({
      conflictFixes: withGitHubConflictFix(row.fixes, {
        atMs: args.nowMs,
        headSha: loaded.head.sha,
        itemId: args.itemId,
      }),
    })
    .where(pullRequest);
}
