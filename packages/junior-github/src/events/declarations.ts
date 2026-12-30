import type {
  EventReach,
  PluginEventDeclaration,
} from "@sentry/junior-plugin-api";
import { GITHUB_DEPLOYMENT_EVENTS } from "./deployment.js";
import { GITHUB_ISSUE_EVENTS } from "./issue.js";
import {
  GITHUB_PULL_REQUEST_COMMENT_EVENTS,
  GITHUB_PULL_REQUEST_EVENTS,
  type GitHubPullRequestEvent,
} from "./pull-request.js";
import { GITHUB_RELEASE_EVENTS } from "./release.js";

const NEEDS_REPO: EventReach = { anyOf: ["repo"] };

const GITHUB_EVENT_PHRASES: Record<string, string> = {
  "issue.closed": "is closed",
  "issue.comment.created": "gets a new comment",
  "issue.opened": "is opened",
  "issue.reopened": "is reopened",
  "issue.updated": "is edited",
  "pull_request.checks.completed": "finishes its checks",
  "pull_request.checks.failed": "fails its checks",
  "pull_request.checks.passed": "passes its checks",
  "pull_request.checks.recovered": "passes its checks again",
  "pull_request.checks.warned": "gets warnings from its checks",
  "pull_request.closed_unmerged": "is closed without merging",
  "pull_request.comment.created": "gets a new comment",
  "pull_request.converted_to_draft": "is converted to a draft",
  "pull_request.merge_conflict": "gets a merge conflict",
  "pull_request.merge_conflict.resolved": "no longer has a merge conflict",
  "pull_request.merged": "is merged",
  "pull_request.opened": "is opened",
  "pull_request.ready_for_review": "is ready for review",
  "pull_request.reopened": "is reopened",
  "pull_request.review.approved": "is approved",
  "pull_request.review.changes_requested": "gets changes requested",
  "pull_request.review.commented": "gets a review comment",
  "pull_request.review_comment.created": "gets an inline review comment",
  "pull_request.review_requested": "gets a review request",
  "pull_request.synchronized": "gets new commits",
};

const GITHUB_FEEDBACK_EVENTS = new Set<string>([
  "issue.comment.created",
  ...GITHUB_PULL_REQUEST_COMMENT_EVENTS,
]);

const GITHUB_CHECK_EVENT_COVERS: Partial<
  Record<GitHubPullRequestEvent, GitHubPullRequestEvent[]>
> = {
  "pull_request.checks.passed": ["pull_request.checks.completed"],
  "pull_request.checks.recovered": [
    "pull_request.checks.passed",
    "pull_request.checks.completed",
  ],
};

function feedbackMark(eventType: string): { feedback?: true } {
  return GITHUB_FEEDBACK_EVENTS.has(eventType) ? { feedback: true } : {};
}

export function gitHubEventDeclarations(
  pullRequestGuidance: Partial<Record<GitHubPullRequestEvent, string>>,
): Record<string, PluginEventDeclaration> {
  const declarations: Record<string, PluginEventDeclaration> = {};
  for (const eventType of GITHUB_DEPLOYMENT_EVENTS) {
    declarations[eventType] = { reach: "all" };
  }
  for (const eventType of GITHUB_RELEASE_EVENTS) {
    declarations[eventType] = { reach: NEEDS_REPO };
  }
  for (const eventType of GITHUB_ISSUE_EVENTS) {
    declarations[eventType] = {
      phrase: GITHUB_EVENT_PHRASES[eventType],
      reach: NEEDS_REPO,
      ...feedbackMark(eventType),
    };
  }
  for (const eventType of GITHUB_PULL_REQUEST_EVENTS) {
    const declaration: PluginEventDeclaration = {
      phrase: GITHUB_EVENT_PHRASES[eventType],
      reach: NEEDS_REPO,
      ...feedbackMark(eventType),
    };
    const guidance = pullRequestGuidance[eventType];
    if (guidance) declaration.guidance = guidance;
    const coveredBy = GITHUB_CHECK_EVENT_COVERS[eventType];
    if (coveredBy) declaration.coveredBy = coveredBy;
    if (
      eventType === "pull_request.merged" ||
      eventType === "pull_request.closed_unmerged"
    ) {
      declaration.terminal = true;
    }
    declarations[eventType] = declaration;
  }
  return declarations;
}
