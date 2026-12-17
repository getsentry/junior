import type {
  EventInput,
  EventPublisher,
  PluginState,
} from "@sentry/junior-plugin-api";
import { gitHubPullRequestResource } from "../events/pull-request.js";
import { gitHubRepoDataSchema } from "../events/scope.js";
import { pullRequestTargets } from "../webhooks/event-targets.js";
import type { GitHubPullRequestRef } from "../webhooks/merge-conflict.js";

const EVENT_TYPE = "pull_request.merge_conflict.resolved";

const MARK_TTL_MS = 30 * 24 * 60 * 60_000;

function markKey(ref: GitHubPullRequestRef): string {
  return `merge-conflict:seen:${ref.repositoryFullName.toLowerCase()}#${ref.number}`;
}

export async function markGitHubConflict(
  state: PluginState,
  ref: GitHubPullRequestRef,
): Promise<void> {
  await state.set(markKey(ref), true, MARK_TTL_MS);
}

export async function hasGitHubConflictMark(
  state: PluginState,
  ref: GitHubPullRequestRef,
): Promise<boolean> {
  return (await state.get(markKey(ref))) === true;
}

export function gitHubConflictResolvedEvents(
  ref: GitHubPullRequestRef,
  headSha: string,
): EventInput[] {
  const repo = gitHubRepoDataSchema.parse(ref.repositoryFullName);
  const resource = gitHubPullRequestResource({ number: ref.number, repo });
  return pullRequestTargets(
    {
      eventKey: `github:merge-conflict-resolved:${resource.identifier}:${headSha}`,
      eventType: EVENT_TYPE,
      identifier: resource.identifier,
      objectType: "code_change",
      occurredAtMs: Date.now(),
      trustedSummary: `${resource.label} no longer has merge conflicts.`,
      data: { repo, pullRequest: ref.number, headSha },
    },
    repo,
  );
}

export async function publishGitHubConflictResolved(args: {
  events: Pick<EventPublisher, "publish">;
  headSha: string;
  ref: GitHubPullRequestRef;
  state: PluginState;
}): Promise<void> {
  const key = markKey(args.ref);
  if (!(await args.state.get(key))) return;
  for (const event of gitHubConflictResolvedEvents(args.ref, args.headSha)) {
    // oxlint-disable-next-line no-await-in-loop -- Publish in order, as webhooks do.
    await args.events.publish(event);
  }
  await args.state.delete(key);
}
