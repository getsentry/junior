import type {
  InboxSnoozeCreateBody,
  InboxViewerSnooze,
} from "@sentry/junior/api/schema";

const PHRASES: Record<string, string> = {
  "issue.closed": "is closed",
  "issue.comment.created": "gets a new comment",
  "issue.opened": "is opened",
  "issue.reopened": "is reopened",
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

export const PULL_REQUEST_RESOURCE = {
  events: [
    "pull_request.checks.completed",
    "pull_request.checks.failed",
    "pull_request.checks.passed",
    "pull_request.checks.recovered",
    "pull_request.checks.warned",
    "pull_request.comment.created",
    "pull_request.opened",
    "pull_request.reopened",
    "pull_request.ready_for_review",
    "pull_request.converted_to_draft",
    "pull_request.synchronized",
    "pull_request.review_requested",
    "pull_request.review.approved",
    "pull_request.review.changes_requested",
    "pull_request.review.commented",
    "pull_request.review_comment.created",
    "pull_request.merged",
    "pull_request.closed_unmerged",
    "pull_request.merge_conflict",
    "pull_request.merge_conflict.resolved",
  ],
  namespace: "github",
  phrases: PHRASES,
  resourceType: "pull_request",
};

const ISSUE_RESOURCE = {
  events: [
    "issue.comment.created",
    "issue.opened",
    "issue.closed",
    "issue.reopened",
  ],
  namespace: "github",
  phrases: PHRASES,
  resourceType: "issue",
};

export function readMockSnoozeResource(url: string) {
  const parsed = URL.parse(url);
  const [owner, , kind, number] = parsed?.pathname.split("/").slice(1) ?? [];
  if (parsed?.host !== "github.com" || owner !== "getsentry" || !number) {
    return undefined;
  }
  if (kind === "pull") return PULL_REQUEST_RESOURCE;
  return kind === "issues" ? ISSUE_RESOURCE : undefined;
}

function resourceName(url: string): string {
  const [owner, repo, , number] =
    URL.parse(url)?.pathname.split("/").slice(1) ?? [];
  return owner && repo && number ? `${owner}/${repo}#${number}` : url;
}

export function mockViewerSnooze(
  body: Pick<InboxSnoozeCreateBody, "triggers" | "untilClosed" | "wakeAt">,
  subjectUrl: string | undefined,
  nowMs: number,
): InboxViewerSnooze {
  const events = (body.triggers ?? []).flatMap((trigger) => {
    const url = trigger.resourceUrl ?? subjectUrl;
    if (!url) return [];
    const phrase = PHRASES[trigger.eventType];
    return [
      {
        eventType: trigger.eventType,
        outcome: trigger.outcome,
        resource: resourceName(url),
        ...(phrase ? { phrase } : undefined),
      },
    ];
  });
  return {
    snoozedAt: new Date(nowMs).toISOString(),
    ...(body.untilClosed ? { untilClosed: true as const } : undefined),
    ...(body.wakeAt ? { wakeAt: body.wakeAt } : undefined),
    ...(events.length > 0 ? { events } : undefined),
  };
}
