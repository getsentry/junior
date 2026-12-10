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

/**
 * A stack merges only with a linear history, so a stacked pull request is
 * rebased, never merged with its base. GitHub rebases the next pull request
 * after a merge, but it stops at a conflict and sends no event for it. The
 * conflict event gives `stack`. `gh stack checkout` reads a bare number as a
 * stack number first, so it gets the stack number.
 */
const STACK_CONFLICT_STEPS =
  "run `gh stack rebase`, resolve each conflict so that both changes stay intact, stage the files, and run `gh stack rebase --continue`. Run the checks again, run `gh stack push`, and confirm that each open pull request in the stack can merge.";

/**
 * Every comment on a pull request gets the same feedback status: a
 * conversation comment, an inline review comment, and a review body. A review
 * sets comment_id only when it has a body. A reply that hands the decision
 * back to the reviewer reaches their Inbox only through the mark
 * (`pull-request-review-again.ts`).
 */
const PULL_REQUEST_FEEDBACK =
  "When Verified details include comment_id, call github_updatePullRequestFeedback after you act on the comment or reply to it, with the exact repo, pull_request, comment_id, and comment_kind from Verified details. Also mark a comment that you push back on, defer, or answer with a question: a change request asks its reviewer to review again only when each of its comments is marked, so an unmarked comment drops the pull request from their Inbox.";

const GITHUB_PULL_REQUEST_EVENT_GUIDANCE: Partial<
  Record<GitHubPullRequestEvent, string>
> = {
  "pull_request.checks.failed":
    "Fix only failures that the pull request causes. Do not skip, disable, or weaken a check to make it pass.",
  // An approval with a body also arrives as review.commented in the same
  // Turn, so this guidance must not tell the agent to hold off on that body.
  "pull_request.review.approved": `When the approval includes actionable feedback, address it like any other review feedback. ${PULL_REQUEST_FEEDBACK}`,
  "pull_request.review.changes_requested": PULL_REQUEST_FEEDBACK,
  "pull_request.review.commented": PULL_REQUEST_FEEDBACK,
  "pull_request.comment.created": PULL_REQUEST_FEEDBACK,
  "pull_request.review_comment.created": `${PULL_REQUEST_FEEDBACK} Then resolve the thread with github_resolvePullRequestReviewThread.`,
  "pull_request.merge_conflict": `\`stack\` in Verified details is the number of the GitHub stack that holds the pull request, or false when none does. With no \`stack\`, read it first: \`gh api 'repos/OWNER/REPO/stacks?pull_request=NUMBER'\`. In a stack, run \`gh stack checkout STACK\` with the stack number, then ${STACK_CONFLICT_STEPS} Not in a stack, fetch base_branch from Verified details and merge it into the pull request branch. Do not rebase. Resolve each conflict so that both the pull request change and the base branch change stay intact. Run the checks again, push, and confirm that the pull request can merge.`,
};

/** Combine provider defaults with app guidance for pull request events. */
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

/** App-configured pull request event behavior. */
export interface GitHubPullRequestEventOptions {
  /** App guidance applied within the matching subscription or event automation instruction. */
  guidance?: Partial<Record<GitHubPullRequestEvent, string>>;
  /**
   * Temporary subscription created after Junior creates a pull request.
   * Defaults to the maintenance Watch below. `false` turns it off.
   */
  subscribeAfterCreate?: GitHubPullRequestSubscriptionConfig | false;
}

/** Temporary subscription created after Junior creates a pull request. */
export interface GitHubPullRequestSubscriptionConfig {
  events: GitHubPullRequestEvent[];
  intent: string;
}

/**
 * Junior maintains the pull requests it creates. The pull request is its own
 * work, so it answers and fixes review feedback without asking first.
 * GitHub already tells people about reviews, approvals, and closes, and the
 * Inbox shows the next action. So the Watch gets approvals and closes only
 * as Quiet Events, and posts in the thread only when a person must act.
 */
const DEFAULT_PULL_REQUEST_SUBSCRIPTION: GitHubPullRequestSubscriptionConfig = {
  events: [
    "pull_request.checks.failed",
    "pull_request.comment.created",
    "pull_request.review.changes_requested",
    "pull_request.review.commented",
    "pull_request.review_comment.created",
  ],
  intent:
    "Maintain pull requests that you create. For actionable review feedback, failed checks, or merge conflicts, inspect the evidence, make scoped fixes, verify them, and push, without asking first. Do not merge it: a person merges it, even when a review says to ship it. Reply on GitHub to review comments and questions, in the thread where they were asked. Post in the originating thread only when a person must decide or act, such as a blocker that you cannot fix. Do not post status updates: GitHub already shows reviews, approvals, fixes, and replies.",
};

/** Resolve the Watch to create after Junior creates a pull request, if any. */
export function gitHubPullRequestSubscription(
  config: GitHubPullRequestSubscriptionConfig | false | undefined,
): GitHubPullRequestSubscriptionConfig | undefined {
  if (config === false) return undefined;
  return config ?? DEFAULT_PULL_REQUEST_SUBSCRIPTION;
}

/**
 * Junior finishes its own drafts. Passing checks start no other step, so the
 * Watch of a draft also gets them. Marking the pull request ready sends the
 * review request. GitHub also asks the code owners then, so a draft with code
 * owners waits for the person who asked for it, unless they said otherwise.
 * A repository's AGENTS.md can also ask that drafts wait for a person. A
 * draft that waits asks only that person to review it on GitHub, and the
 * Inbox item follows from that request, so the thread gets no message.
 * It gets `pull_request.checks.completed`, not one Turn per passing suite,
 * and not `checks.passed`, which misses required checks after a failure.
 */
const DRAFT_CHECKS_COMPLETED_GUIDANCE =
  "If the pull request is still a draft, call github_getPullRequest and read its `checks`, `code_owners`, and `agents_md`. When `checks.required` is `passing` and no decision is open, in the pull request body or in an open inbox item that waits on the person who asked for it: mark it ready with github_updatePullRequest and draft false, when the person who asked for it said to mark it ready, or when `code_owners` is empty and `agents_md` does not ask for draft pull requests or say that a person marks them ready. Otherwise keep it a draft, because marking it ready would ask the code owners to review or break the AGENTS.md rule, and call github_updatePullRequest with request_review true, so GitHub asks the person who asked for it to review it. Their Inbox then asks them to review it and mark it ready, so stay silent in the thread. When it is `failing`, fix the failing checks like a failed check. When it is `pending` or `not_reported`, stay silent. `not_reported` means the required checks may not have reported on the latest commit yet, not that none are required.";

/**
 * The requester's approval is the review that a held draft waits for. Marking
 * it ready then asks the code owners after the requester has looked. A draft
 * that the requester asked to keep, or that AGENTS.md leaves for a person to
 * mark ready, stays a draft, and its Inbox item asks the requester to mark it
 * ready (`webhooks/pull-request-action.ts`). Whether Junior held the draft, or the requester
 * asked to keep it, is in the Conversation, so the agent decides.
 */
const DRAFT_APPROVED_GUIDANCE =
  "If the pull request is still a draft and `sender_login` in Verified details is `opener_username`, the person who asked for it approved it. Call github_getPullRequest and read its `agents_md`. Mark it ready with github_updatePullRequest and draft false, so GitHub asks its code owners now that this person has looked. Keep it a draft when this person asked to keep it a draft, or when `agents_md` says that a person marks drafts ready: their Inbox then asks them to mark it ready. Stay silent in the thread.";

/**
 * State changes that need no action but that a later Turn must know, so that
 * it does not call an approved pull request unreviewed, or a closed one
 * open. An app config that lists one of them keeps it as a normal Event that
 * starts a Turn.
 */
const QUIET_PULL_REQUEST_EVENTS = [
  "pull_request.review.approved",
  "pull_request.closed_unmerged",
] as const satisfies readonly GitHubPullRequestEvent[];

/**
 * A merged pull request is often one step of a larger request, so the merge
 * is when the next step starts. The general Watch rule already ends the Turn
 * quietly when nothing is left.
 */
const MERGED_GUIDANCE =
  "This pull request can be one step of a larger request in this Conversation. If that request has work left, such as a follow-up that you said you would do, continue it now without asking, and reply with the result.";

/** One Watch that the plugin creates after Junior creates a pull request. */
export type GitHubPullRequestCreateWatch = {
  events: GitHubPullRequestEvent[];
  guidance?: Partial<Record<GitHubPullRequestEvent, string>>;
  intent: string;
  match?: { isDraft: true };
  quietEvents?: GitHubPullRequestEvent[];
};

/**
 * Build the Watches created after Junior creates a pull request. A draft
 * also gets a Watch that matches only while it is a draft, so its passing
 * checks and approvals stop waking Junior once it is ready.
 */
export function gitHubPullRequestCreateWatches(
  config: GitHubPullRequestSubscriptionConfig,
  pullRequest: { draft: boolean },
): {
  watch: GitHubPullRequestCreateWatch;
  draftWatch?: GitHubPullRequestCreateWatch;
} {
  const quietEvents = [
    ...QUIET_PULL_REQUEST_EVENTS,
    // A draft can leave draft state without Junior, such as when a person
    // marks it ready. A ready pull request has no such change to learn.
    ...(pullRequest.draft ? ["pull_request.ready_for_review" as const] : []),
  ].filter((eventType) => !config.events.includes(eventType));
  const watch: GitHubPullRequestCreateWatch = {
    events: [
      ...new Set([
        ...config.events,
        // GitHub sends no webhook for a new conflict, so keep the pull
        // request ready to merge even when the app config omits this event.
        "pull_request.merge_conflict" as const,
        // The rest of the request may wait on the merge (MERGED_GUIDANCE).
        "pull_request.merged" as const,
        ...quietEvents,
      ]),
    ],
    ...(quietEvents.length > 0 ? { quietEvents } : undefined),
    guidance: { "pull_request.merged": MERGED_GUIDANCE },
    intent: config.intent,
  };
  if (!pullRequest.draft) return { watch };
  return {
    watch,
    draftWatch: {
      events: [
        "pull_request.checks.completed",
        // The requester's approval of a draft can mark it ready, so it
        // starts a Turn. The other Watch gets it quietly.
        "pull_request.review.approved",
      ],
      guidance: {
        "pull_request.checks.completed": DRAFT_CHECKS_COMPLETED_GUIDANCE,
        "pull_request.review.approved": DRAFT_APPROVED_GUIDANCE,
      },
      intent: config.intent,
      match: { isDraft: true },
    },
  };
}

export const GITHUB_PULL_REQUEST_SUGGESTED_EVENTS = [
  "pull_request.checks.failed",
  "pull_request.comment.created",
  "pull_request.ready_for_review",
  "pull_request.review.changes_requested",
  "pull_request.review.commented",
  "pull_request.review_comment.created",
  "pull_request.merged",
  "pull_request.closed_unmerged",
  "pull_request.merge_conflict",
] as const;

/**
 * Merge conflict events. GitHub sends no webhook when a pull request gets a
 * conflict or loses it, so the plugin reads the pull request for them.
 */
const GITHUB_MERGE_CONFLICT_EVENTS = new Set<GitHubPullRequestEvent>([
  "pull_request.merge_conflict",
  "pull_request.merge_conflict.resolved",
]);

/** Pull request events that a GitHub webhook payload describes. */
const GITHUB_PULL_REQUEST_PAYLOAD_EVENTS = GITHUB_PULL_REQUEST_EVENTS.filter(
  (eventType) => !GITHUB_MERGE_CONFLICT_EVENTS.has(eventType),
);

/** Pull request events that a comment or review starts. */
const GITHUB_PULL_REQUEST_COMMENT_EVENTS = [
  "pull_request.comment.created",
  "pull_request.review.approved",
  "pull_request.review.changes_requested",
  "pull_request.review.commented",
  "pull_request.review_comment.created",
] as const satisfies readonly GitHubPullRequestEvent[];

/** Pull request events that a check suite result starts. */
const GITHUB_PULL_REQUEST_CHECK_EVENTS = [
  "pull_request.checks.completed",
  "pull_request.checks.failed",
  "pull_request.checks.passed",
  "pull_request.checks.recovered",
] as const satisfies readonly GitHubPullRequestEvent[];

/**
 * Exact values GitHub may set on pull request event data. Missing keys do not
 * match. The opener and author values load in
 * `webhooks/pull-request-match-data.ts` for every payload pull request event.
 * The pull request comment webhook has no head branch. A check suite result
 * that GitHub links to no pull request has no `pullRequest`. The webhook
 * checks for a Watch or event automation before it reads a pull request for
 * a conflict, so `pull_request.merge_conflict` and
 * `pull_request.merge_conflict.resolved` match only `repo` and
 * `pullRequest`.
 */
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

/** The identifier shape that `gitHubPullRequestResource` builds. */
export const GITHUB_PULL_REQUEST_IDENTIFIER = {
  format: "owner/repo#number",
  pattern: String.raw`^[^\s/:#]+\/[^\s/:#]+#\d+$`,
};

/** Build the stable pull request identity shared by tools and webhooks. */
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

/**
 * Describe a pull request as a resource that a conversation can watch.
 * Return undefined when the host cannot create Watches.
 */
export function gitHubPullRequestSubscribable(input: {
  /** `ctx.events.canSubscribe` from the tool context. */
  canSubscribe: boolean;
  number: number;
  repo: string;
  /** Events already covered by a forced subscription; omit them from suggestions. */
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
