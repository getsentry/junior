/**
 * Publish `pull_request.merge_conflict` for one conflicted pull request that
 * a Watch or event automation wants and that `policy.ts` allows, with its
 * stack. The heartbeat and the patch task after Junior's own push
 * (`pull-request-patches.ts`) publish here. The webhook returns its events
 * to the delivery instead, so they publish in delivery order.
 */
import type { EventPublisher } from "@sentry/junior-plugin-api";
import {
  gitHubMergeConflictEvents,
  type LoadGitHubPullRequestStacks,
  withGitHubConflictStack,
} from "../webhooks/merge-conflict.js";
import { applyGitHubConflictPolicy } from "./policy.js";

type PolicyArgs = Parameters<typeof applyGitHubConflictPolicy>[0];

/** Apply the conflict policy to one pull request and publish its events. */
export async function publishGitHubConflict(
  args: Omit<PolicyArgs, "events"> & {
    events: EventPublisher;
    loadStacks?: LoadGitHubPullRequestStacks | undefined;
  },
): Promise<void> {
  const events = gitHubMergeConflictEvents({
    ...args.ref,
    conflict: args.conflict,
  });
  // Conflict events match only `repo` and `pullRequest`.
  if (!(await args.events.hasMatch?.(events))) return;
  const allowed = await applyGitHubConflictPolicy({ ...args, events });
  for (const event of await withGitHubConflictStack(allowed, args)) {
    // oxlint-disable-next-line no-await-in-loop -- Publish in order, so watchers see events in the order they happened.
    await args.events.publish(event);
  }
}
