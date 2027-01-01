import {
  eventMatchFieldsSchema,
  type SubscribableResource,
} from "@sentry/junior-plugin-api";
import { gitHubCommentMatchFields } from "./comment.js";
import {
  gitHubCommitMatchFields,
  gitHubRepoDataSchema,
  gitHubRepoMatchFields,
} from "./scope.js";

export const GITHUB_PULL_REQUEST_EVENTS = [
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
] as const;
export type GitHubPullRequestEvent =
  (typeof GITHUB_PULL_REQUEST_EVENTS)[number];

const STACK_CONFLICT_STEPS =
  "run `gh stack rebase`, resolve each conflict so that both changes stay intact, stage the files, and run `gh stack rebase --continue`. Run the checks again, run `gh stack push`, and confirm that each open pull request in the stack can merge.";

const PULL_REQUEST_FEEDBACK =
  "When Verified details include comment_id, call github_updatePullRequestFeedback after you act on the comment or reply to it, with the exact repo, pull_request, comment_id, and comment_kind from Verified details. Also mark a comment that you push back on, defer, or answer with a question: a change request asks its reviewer to review again only when each of its comments is marked.";

const GITHUB_PULL_REQUEST_EVENT_GUIDANCE: Partial<
  Record<GitHubPullRequestEvent, string>
> = {
  "pull_request.checks.failed":
    "Fix only failures that the pull request causes. Do not skip, disable, or weaken a check to make it pass.",
  "pull_request.checks.warned":
    "The checks can pass with these warnings. Fix and push only the warnings that are right and that the pull request causes. Leave the others as they are, and do not change or silence a check to remove one.",
  "pull_request.review.approved": `When the approval includes actionable feedback, address it like any other review feedback. ${PULL_REQUEST_FEEDBACK}`,
  "pull_request.review.changes_requested": PULL_REQUEST_FEEDBACK,
  "pull_request.review.commented": PULL_REQUEST_FEEDBACK,
  "pull_request.comment.created": PULL_REQUEST_FEEDBACK,
  "pull_request.review_comment.created": PULL_REQUEST_FEEDBACK,
  "pull_request.merge_conflict": `\`stack\` in Verified details is the number of the GitHub stack that holds the pull request, or false when none does. With no \`stack\`, read it first: \`gh api 'repos/OWNER/REPO/stacks?pull_request=NUMBER'\`. In a stack, run \`gh stack checkout STACK\` with the stack number, then ${STACK_CONFLICT_STEPS} Not in a stack, fetch base_branch from Verified details and merge it into the pull request branch. Do not rebase. Resolve each conflict so that both the pull request change and the base branch change stay intact. Run the checks again, push, and confirm that the pull request can merge.`,
};

export function gitHubPullRequestEventGuidance(
  guidance?: Partial<Record<GitHubPullRequestEvent, string>>,
): Partial<Record<GitHubPullRequestEvent, string>> {
  const merged = { ...GITHUB_PULL_REQUEST_EVENT_GUIDANCE };
  for (const eventType of GITHUB_PULL_REQUEST_EVENTS) {
    const extra = guidance?.[eventType]?.trim();
    if (!extra) continue;
    const base = merged[eventType];
    merged[eventType] = base ? `${base} ${extra}` : extra;
  }
  return merged;
}

export interface GitHubPullRequestEventOptions {
  guidance?: Partial<Record<GitHubPullRequestEvent, string>>;
  subscribeAfterCreate?: GitHubPullRequestSubscriptionConfig | false;
}

export interface GitHubPullRequestSubscriptionConfig {
  events: GitHubPullRequestEvent[];
  intent: string;
}

const DEFAULT_PULL_REQUEST_SUBSCRIPTION: GitHubPullRequestSubscriptionConfig = {
  events: [
    "pull_request.checks.failed",
    "pull_request.checks.warned",
    "pull_request.comment.created",
    "pull_request.review.changes_requested",
    "pull_request.review.commented",
    "pull_request.review_comment.created",
  ],
  intent:
    "Maintain pull requests that you create. For actionable review feedback, failed checks, check warnings, or merge conflicts, inspect the evidence, make scoped fixes, verify them, and push, without asking first. Do not merge it: a person merges it, even when a review says to ship it. Reply on GitHub to review comments and questions, in the thread where they were asked. Post in the originating thread only when a person must decide or act, such as a blocker that you cannot fix. Do not post status updates: GitHub already shows reviews, approvals, fixes, and replies.",
};

export function gitHubPullRequestSubscription(
  config: GitHubPullRequestSubscriptionConfig | false | undefined,
): GitHubPullRequestSubscriptionConfig | undefined {
  if (config === false) return undefined;
  return config ?? DEFAULT_PULL_REQUEST_SUBSCRIPTION;
}

const QUIET_PULL_REQUEST_EVENTS = [
  "pull_request.review.approved",
  "pull_request.closed_unmerged",
] as const satisfies readonly GitHubPullRequestEvent[];

const MERGED_GUIDANCE =
  "This pull request can be one step of a larger request in this Thread. If that request has work left, such as a follow-up that you said you would do, continue it now without asking, and reply with the result, such as the next pull request. A person reviews that pull request next, so the reply is not a status update.";

export function gitHubPullRequestCreateWatch(
  config: GitHubPullRequestSubscriptionConfig,
  pullRequest: { draft: boolean },
): {
  events: GitHubPullRequestEvent[];
  guidance?: Partial<Record<GitHubPullRequestEvent, string>>;
  intent: string;
  quietEvents?: GitHubPullRequestEvent[];
} {
  const quietEvents = [
    ...QUIET_PULL_REQUEST_EVENTS,
    ...(pullRequest.draft ? ["pull_request.ready_for_review" as const] : []),
  ].filter((eventType) => !config.events.includes(eventType));
  return {
    events: [
      ...new Set([
        ...config.events,
        "pull_request.merge_conflict" as const,
        "pull_request.merged" as const,
        ...quietEvents,
      ]),
    ],
    ...(quietEvents.length > 0 ? { quietEvents } : undefined),
    guidance: { "pull_request.merged": MERGED_GUIDANCE },
    intent: config.intent,
  };
}

export const GITHUB_PULL_REQUEST_SUGGESTED_EVENTS = [
  "pull_request.checks.failed",
  "pull_request.checks.warned",
  "pull_request.comment.created",
  "pull_request.ready_for_review",
  "pull_request.review.changes_requested",
  "pull_request.review.commented",
  "pull_request.review_comment.created",
  "pull_request.merged",
  "pull_request.closed_unmerged",
  "pull_request.merge_conflict",
] as const;

const GITHUB_MERGE_CONFLICT_EVENTS = new Set<GitHubPullRequestEvent>([
  "pull_request.merge_conflict",
  "pull_request.merge_conflict.resolved",
]);

const GITHUB_PULL_REQUEST_PAYLOAD_EVENTS = GITHUB_PULL_REQUEST_EVENTS.filter(
  (eventType) => !GITHUB_MERGE_CONFLICT_EVENTS.has(eventType),
);

export const GITHUB_PULL_REQUEST_COMMENT_EVENTS = [
  "pull_request.comment.created",
  "pull_request.review.approved",
  "pull_request.review.changes_requested",
  "pull_request.review.commented",
  "pull_request.review_comment.created",
] as const satisfies readonly GitHubPullRequestEvent[];

const GITHUB_PULL_REQUEST_CHECK_EVENTS = [
  "pull_request.checks.completed",
  "pull_request.checks.failed",
  "pull_request.checks.passed",
  "pull_request.checks.recovered",
  "pull_request.checks.warned",
] as const satisfies readonly GitHubPullRequestEvent[];

export const GITHUB_PULL_REQUEST_MATCH_FIELDS = eventMatchFieldsSchema.parse({
  ...gitHubCommentMatchFields(GITHUB_PULL_REQUEST_COMMENT_EVENTS),
  ...gitHubRepoMatchFields(GITHUB_PULL_REQUEST_EVENTS),
  ...gitHubCommitMatchFields(GITHUB_PULL_REQUEST_CHECK_EVENTS),
  pullRequest: {
    kind: "number",
    description: "pull request number, such as 946",
    events: [...GITHUB_PULL_REQUEST_EVENTS],
  },
  authors: {
    kind: "string",
    list: true,
    description:
      "GitHub logins of the commit authors and Co-authored-by people, including bots such as this GitHub App",
    events: [...GITHUB_PULL_REQUEST_PAYLOAD_EVENTS],
  },
  headBranch: {
    kind: "string",
    description: "head branch name from the webhook",
    events: GITHUB_PULL_REQUEST_PAYLOAD_EVENTS.filter(
      (eventType) => eventType !== "pull_request.comment.created",
    ),
  },
  isDraft: {
    kind: "boolean",
    description: "true when the pull request is a draft",
    events: [...GITHUB_PULL_REQUEST_PAYLOAD_EVENTS],
  },
  openerEmail: {
    kind: "string",
    description:
      "opener email when GitHub sends it; missing on pull requests that this GitHub App opened",
    events: [...GITHUB_PULL_REQUEST_PAYLOAD_EVENTS],
  },
  openerUsername: {
    kind: "string",
    description:
      "login of who opened the pull request; on pull requests that this GitHub App opened, the person who asked for it, missing until that person is saved",
    events: [...GITHUB_PULL_REQUEST_PAYLOAD_EVENTS],
  },
  openerRole: {
    kind: "string",
    description:
      "opener's repository role: admin, maintain, write, triage, read, none (no access, such as most bots), or a custom role name",
    events: [...GITHUB_PULL_REQUEST_PAYLOAD_EVENTS],
  },
});

export const GITHUB_PULL_REQUEST_IDENTIFIER = {
  format: "owner/repo#number",
  pattern: String.raw`^[^\s/:#]+\/[^\s/:#]+#\d+$`,
};

export function gitHubPullRequestResource(input: {
  number: number;
  repo: string;
}): Pick<SubscribableResource, "label" | "namespace" | "identifier"> {
  return {
    label: `GitHub PR ${input.repo}#${input.number}`,
    namespace: "github",
    identifier: `${input.repo.toLowerCase()}#${input.number}`,
  };
}

export function gitHubPullRequestSubscribable(input: {
  canSubscribe: boolean;
  number: number;
  repo: string;
  omitSuggestedEvents?: readonly string[];
}): SubscribableResource | undefined {
  if (!input.canSubscribe) return undefined;
  const omitted = new Set(input.omitSuggestedEvents ?? []);
  const suggestedEvents = GITHUB_PULL_REQUEST_SUGGESTED_EVENTS.filter(
    (eventType) => !omitted.has(eventType),
  );
  return {
    ...gitHubPullRequestResource(input),
    match: {
      repo: gitHubRepoDataSchema.parse(input.repo),
      pull_request: input.number,
    },
    ...(suggestedEvents.length > 0
      ? { suggested_events: [...suggestedEvents] }
      : undefined),
    supported_events: [...GITHUB_PULL_REQUEST_EVENTS],
    type: "pull_request",
  };
}
