import { repoPath } from "./tool-support/github-api.js";

const STATUS_TO_REACTION_CONTENT = {
  reviewing: "eyes",
  addressed: "+1",
  declined: "-1",
} as const;
export const FEEDBACK_REACTION_CONTENTS = new Set<string>(
  Object.values(STATUS_TO_REACTION_CONTENT),
);
export type FeedbackStatus = keyof typeof STATUS_TO_REACTION_CONTENT;
type PullRequestCommentKind = "conversation" | "review";

const GRAPHQL_REACTION_CONTENT: Record<string, string> = {
  eyes: "EYES",
  "+1": "THUMBS_UP",
  "-1": "THUMBS_DOWN",
};
export const REST_REACTION_CONTENT = new Map(
  Object.entries(GRAPHQL_REACTION_CONTENT).map(([rest, graphql]) => [
    graphql,
    rest,
  ]),
);

export interface PullRequestCommentRef {
  owner: string;
  name: string;
  commentKind: PullRequestCommentKind;
  commentId: number;
}

export function pullRequestCommentPath(input: PullRequestCommentRef): string {
  const segment = input.commentKind === "conversation" ? "issues" : "pulls";
  return `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}/${segment}/comments/${input.commentId}`;
}

export function pullRequestCommentReactionsPath(
  input: PullRequestCommentRef,
): string {
  return `${pullRequestCommentPath(input)}/reactions`;
}

export function pullRequestFeedbackReactionContent(
  status: FeedbackStatus,
): (typeof STATUS_TO_REACTION_CONTENT)[FeedbackStatus] {
  return STATUS_TO_REACTION_CONTENT[status];
}

export function pullRequestReviewPath(input: {
  owner: string;
  name: string;
  pullRequest: number;
  reviewId: number;
}): string {
  return `${repoPath(input)}/pulls/${input.pullRequest}/reviews/${input.reviewId}`;
}

export function graphqlReactionContent(content: string): string {
  return GRAPHQL_REACTION_CONTENT[content] ?? content;
}
