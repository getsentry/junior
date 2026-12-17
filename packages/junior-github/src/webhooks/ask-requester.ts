import type { PluginLogger, PluginState } from "@sentry/junior-plugin-api";
import { logFailOpenFailure } from "./fail-open-log.js";
import {
  type GitHubInstallationEnv,
  requestPullRequestReviewers,
} from "./installation-requests.js";
import {
  type GitHubPullRequestMergeState,
  withRequestedReview,
} from "./pull-request-merge-state.js";
import type { GitHubPullRequestTarget } from "./pull-request-people.js";
import {
  dropGitHubReviewAskedBySync,
  markGitHubReviewAskedBySync,
} from "./review-requests.js";

export async function askRequesterToReview(
  args: {
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
    state: PluginState;
  },
  target: GitHubPullRequestTarget,
  state: GitHubPullRequestMergeState,
  login: string,
): Promise<GitHubPullRequestMergeState | "changed" | undefined> {
  await markGitHubReviewAskedBySync(args.state, target, login);
  let response: Awaited<ReturnType<typeof requestPullRequestReviewers>>;
  try {
    response = await requestPullRequestReviewers(args.env, {
      ...target,
      reviewers: [login],
    });
  } catch (error) {
    await dropGitHubReviewAskedBySync(args.state, target, login);
    logFailOpenFailure(args.log, "GitHub review request failed", error, {
      number: target.number,
      repository: target.repositoryFullName,
    });
    return undefined;
  }
  return (
    withRequestedReview(state, { ...response, at: new Date(), login }) ??
    "changed"
  );
}
