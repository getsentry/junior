import type {
  CodeChangeInput,
  PluginCodeChanges,
  PluginThreadChanges,
  PluginLogger,
} from "@sentry/junior-plugin-api";
import type { GitHubDb } from "../db/database.js";
import { syncGitHubPullRequestRequesters } from "../pull-request-requesters/code-index.js";
import { logFailOpenFailure } from "../webhooks/fail-open-log.js";
import { endedGitHubPullRequestItemChanges } from "../webhooks/pull-request-action.js";
import {
  type GitHubPullRequestOutcomeInput,
  recordGitHubPullRequestOutcome,
} from "./store.js";

export function githubCodeChange(
  outcome: GitHubPullRequestOutcomeInput,
): CodeChangeInput {
  return {
    closedAt: outcome.closedAt,
    mergedAt: outcome.mergedAt,
    number: outcome.number,
    openedAt: outcome.openedAt,
    providerId: outcome.pullRequestId,
    repository: {
      name: outcome.repositoryFullName,
      providerId: outcome.repositoryId,
    },
    state: outcome.state === "closed_unmerged" ? "closed" : outcome.state,
    title: outcome.title,
    updatedAt: outcome.updatedAt,
  };
}

export async function applyGitHubPullRequestOutcome(args: {
  codeChanges: PluginCodeChanges;
  threadChanges: PluginThreadChanges;
  db: GitHubDb;
  log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  outcome: GitHubPullRequestOutcomeInput;
}): Promise<Awaited<ReturnType<typeof recordGitHubPullRequestOutcome>>> {
  const { outcome } = args;
  const state =
    outcome.state === "open"
      ? undefined
      : outcome.state === "merged"
        ? "merged"
        : "closed";
  const ended = state
    ? await endedGitHubPullRequestItemChanges({
        db: args.db,
        state,
        target: outcome,
      })
    : undefined;
  const recorded = await recordGitHubPullRequestOutcome(args.db, outcome);
  if (!recorded.applied) return recorded;
  await args.codeChanges.record(githubCodeChange(outcome));
  await syncGitHubPullRequestRequesters({
    codeChanges: args.codeChanges,
    db: args.db,
    numbers: [outcome.number],
    repositoryFullName: outcome.repositoryFullName,
  });
  if (ended) {
    try {
      await args.threadChanges.apply({ inboxItems: ended.inboxItems });
    } catch (error) {
      logFailOpenFailure(
        args.log,
        "GitHub ended pull request change failed",
        error,
        { number: outcome.number, repository: outcome.repositoryFullName },
      );
    }
  }
  return recorded;
}
