import type { PluginInboxItems } from "@sentry/junior-plugin-api";
import type { GitHubPullRequestAction } from "../db/schema.js";
import {
  GITHUB_INBOX_SUBJECTS,
  pullRequestSubject,
} from "../inbox-subjects.js";
import type { GitHubReviewAskReason } from "../pull-request-review-again.js";
import type { GitHubPullRequestMergeState } from "./pull-request-merge-state.js";
import {
  mergeAskEndedReason,
  PULL_REQUEST_ASKS,
} from "./pull-request-next-action.js";

type CloseReason = { reason: string; status: "done" | "dismissed" };

export type EndedState = Exclude<GitHubPullRequestMergeState["state"], "open">;

export const ENDED_REASONS: Record<EndedState, CloseReason> = {
  closed: {
    reason: "The pull request closed without merging.",
    status: "dismissed",
  },
  merged: { reason: "The pull request merged.", status: "done" },
};

function closeReason(
  state: GitHubPullRequestMergeState,
  previous: GitHubPullRequestAction | undefined,
  mergeAccess: boolean | undefined,
): CloseReason {
  return previous === "merge"
    ? mergeAskEndedReason(state, mergeAccess)
    : { reason: "The review request ended.", status: "done" };
}

const REVIEW_AGAIN_TEXT: Record<GitHubReviewAskReason, string> = {
  checks: "Checks now pass, and every comment is handled.",
  handled: "Every comment on your review is handled.",
  question: "A comment asks you a question.",
};

function requesterText(
  action: GitHubPullRequestAction,
  number: number,
  reason: GitHubReviewAskReason | undefined,
  state: GitHubPullRequestMergeState,
): string | undefined {
  if (action === "merge") {
    return state.reviewOutcome === "approved"
      ? undefined
      : `GitHub says that #${number} can merge with no review. Review it, then merge it.`;
  }
  const asked = reason ? REVIEW_AGAIN_TEXT[reason] : undefined;
  if (action === "review") return asked;
  if (action === "mark_ready") {
    return `You approved #${number}. Mark it ready for review.`;
  }
  const step = `#${number} is a draft. Review it, then mark it ready for review.`;
  return asked ? `${asked} ${step}` : step;
}

export async function showPullRequestItem(
  items: PluginInboxItems,
  args: {
    action: GitHubPullRequestAction | undefined;
    askedReviewerIdentityIds: string[];
    mergeAccess: boolean | undefined;
    number: number;
    previous: GitHubPullRequestAction | undefined;
    pullRequestId: string;
    reason: GitHubReviewAskReason | undefined;
    requester: { asked: boolean; identityId: string };
    reviewerIdentityIds: string[];
    state: GitHubPullRequestMergeState;
  },
): Promise<void> {
  const { action, number, state } = args;
  const subject = pullRequestSubject(
    GITHUB_INBOX_SUBJECTS.pullRequest,
    args.pullRequestId,
  );
  if (state.state !== "open") {
    await items.close({ subject, ...ENDED_REASONS[state.state] });
    return;
  }
  const requesterAsks = action !== undefined;
  const reviewers = args.reviewerIdentityIds.filter(
    (identityId) => identityId !== args.requester.identityId,
  );
  const assignees = [
    ...(requesterAsks ? [args.requester.identityId] : []),
    ...reviewers,
  ];
  if (assignees.length === 0) {
    await items.close({
      subject,
      ...closeReason(state, args.previous, args.mergeAccess),
    });
    return;
  }
  const ask = action
    ? PULL_REQUEST_ASKS.labels[action]
    : PULL_REQUEST_ASKS.defaultLabel;
  const requesterLine =
    action && requesterText(action, number, args.reason, state);
  const lines = [
    ...(requesterLine ? [requesterLine] : []),
    ...(reviewers.length > 0 && ask !== PULL_REQUEST_ASKS.labels.review
      ? [`GitHub asks you to review #${number}.`]
      : []),
  ];
  await items.upsert({
    askedIdentityIds: [
      ...(requesterAsks && args.requester.asked
        ? [args.requester.identityId]
        : []),
      ...args.askedReviewerIdentityIds.filter((identityId) =>
        reviewers.includes(identityId),
      ),
    ],
    assigneeIdentityIds: assignees,
    body: [...lines, state.url].join("\n\n"),
    subject,
    waitsOnAssignees: true,
  });
}
