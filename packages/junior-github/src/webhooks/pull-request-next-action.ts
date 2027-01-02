import type { GitHubPullRequestAction } from "../db/schema.js";
import type {
  GitHubPullRequestActivity,
  GitHubPullRequestMergeState,
} from "./pull-request-merge-state.js";

export function sameLogin(a: string, b: string | undefined): boolean {
  return b !== undefined && a.toLowerCase() === b.toLowerCase();
}

export interface LatestActivity {
  actedAt?: Date;
  askedAt?: Date;
  decided?: { at: Date; state: string };
  readiedAt?: Date;
  removedAt?: Date;
  requesterAt?: Date;
  review?: { at: Date; state: string };
}

export function latestActivity(
  activity: GitHubPullRequestActivity[],
  requesterLogin: string | undefined,
): LatestActivity {
  const latest: LatestActivity = {};
  const keep = (
    key: Exclude<keyof LatestActivity, "decided" | "review">,
    at: Date,
  ) => {
    const saved = latest[key];
    if (!saved || at > saved) latest[key] = at;
  };
  for (const entry of activity) {
    if (!sameLogin(entry.login, requesterLogin)) continue;
    if (entry.kind === "reviewRequest") keep("askedAt", entry.at);
    else if (entry.kind === "reviewRequestRemoved") keep("removedAt", entry.at);
    else if (entry.kind === "readyForReview") {
      keep("actedAt", entry.at);
      keep("readiedAt", entry.at);
    } else {
      keep("requesterAt", entry.at);
      if (entry.review !== "COMMENTED") keep("actedAt", entry.at);
      const review = entry.review && { at: entry.at, state: entry.review };
      if (review && (!latest.review || review.at > latest.review.at)) {
        latest.review = review;
      }
      if (
        review &&
        review.state !== "COMMENTED" &&
        (!latest.decided || review.at > latest.decided.at)
      ) {
        latest.decided = review;
      }
    }
  }
  return latest;
}

export function requesterFeedback(
  state: GitHubPullRequestMergeState,
  activity: LatestActivity,
): boolean {
  const { decided, review } = activity;
  if (state.draft || !review) return false;
  if (review.state === "CHANGES_REQUESTED") return true;
  if (review.state !== "COMMENTED") return false;
  if (decided?.state !== "APPROVED" && decided?.state !== "DISMISSED") {
    return true;
  }
  const askedAt = timeOf(activity.askedAt);
  return askedAt > decided.at.getTime() && review.at.getTime() > askedAt;
}

export function timeOf(at: Date | undefined): number {
  return at ? at.getTime() : Number.NEGATIVE_INFINITY;
}

export function removedOwnRequest(activity: LatestActivity): boolean {
  return timeOf(activity.removedAt) > timeOf(activity.askedAt);
}

export function nextAction(
  state: GitHubPullRequestMergeState,
  requester: {
    actedLast: boolean;
    askedAgain: boolean;
    feedback: boolean;
    login: string | undefined;
    readiedLast: boolean;
    mergeAccess: boolean;
  },
  saved: GitHubPullRequestAction | undefined,
): { action?: GitHubPullRequestAction } | undefined {
  if (state.state !== "open") return {};
  const canMerge =
    requester.mergeAccess &&
    !state.draft &&
    !state.autoMerge &&
    !state.inMergeQueue &&
    !state.mergeQueueFailed &&
    !state.baseOpen &&
    !state.reviewPending &&
    !requester.feedback;
  if (
    canMerge &&
    state.mergeableState === "clean" &&
    state.reviewOutcome !== "changesRequested"
  ) {
    return { action: "merge" };
  }
  if (canMerge && !state.mergeableState && saved === "merge") return undefined;
  const review = state.draft ? "review_draft" : "review";
  if (requester.askedAgain && !requester.readiedLast) return { action: review };
  if (
    isRequested(state, requester.login) &&
    !requester.readiedLast &&
    (!requester.actedLast || !requester.feedback)
  ) {
    return { action: review };
  }
  if (state.draft && state.requesterApproved) return { action: "mark_ready" };
  if (canMerge && !state.mergeableState) return undefined;
  return {};
}

function isRequested(
  state: GitHubPullRequestMergeState,
  login: string | undefined,
): boolean {
  const lower = login?.toLowerCase();
  return state.requestedReviewers.some(
    (reviewer) => reviewer.toLowerCase() === lower,
  );
}

export function inLimbo(
  state: GitHubPullRequestMergeState,
  activity: LatestActivity,
  login: string,
): boolean {
  return (
    state.state === "open" &&
    !state.draft &&
    !state.autoMerge &&
    !state.inMergeQueue &&
    !isRequested(state, login) &&
    !requesterFeedback(state, activity) &&
    !removedOwnRequest(activity) &&
    timeOf(activity.actedAt) <= timeOf(state.headCommittedAt) &&
    state.reviewOutcome === undefined
  );
}

export const PULL_REQUEST_ASKS = {
  defaultLabel: "Review requested",
  labels: {
    mark_ready: "Review requested",
    merge: "Ready to merge",
    review: "Review requested",
    review_draft: "Review requested",
  },
} as const satisfies {
  defaultLabel: string;
  labels: Record<GitHubPullRequestAction, string>;
};

export function mergeAskEndedReason(
  state: GitHubPullRequestMergeState,
  mergeAccess: boolean | undefined,
): { reason: string; status: "done" | "dismissed" } {
  if (state.autoMerge) {
    return { reason: "Auto-merge is on.", status: "dismissed" };
  }
  if (state.inMergeQueue) {
    return { reason: "It is in the merge queue.", status: "done" };
  }
  if (mergeAccess === false) {
    return {
      reason: "Only a person with write access can merge it.",
      status: "dismissed",
    };
  }
  if (state.baseOpen) {
    return {
      reason: "It merges after the pull request below it.",
      status: "dismissed",
    };
  }
  return {
    reason: "The pull request is no longer ready to merge.",
    status: "dismissed",
  };
}

export function conflictGone(state: GitHubPullRequestMergeState): boolean {
  return !!state.mergeableState && state.mergeableState !== "dirty";
}
