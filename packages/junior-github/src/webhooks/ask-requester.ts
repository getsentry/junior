import type { PluginState } from "@sentry/junior-plugin-api";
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
  args: { env: GitHubInstallationEnv; state: PluginState },
  target: GitHubPullRequestTarget,
  state: GitHubPullRequestMergeState,
  login: string,
): Promise<GitHubPullRequestMergeState | "changed"> {
  await markGitHubReviewAskedBySync(args.state, target, login);
  let response: Awaited<ReturnType<typeof requestPullRequestReviewers>>;
  try {
    response = await requestPullRequestReviewers(args.env, {
      ...target,
      reviewers: [login],
    });
  } catch (error) {
    await dropGitHubReviewAskedBySync(args.state, target, login);
    throw error;
  }
  return (
    withRequestedReview(state, { ...response, at: new Date(), login }) ??
    "changed"
  );
}
