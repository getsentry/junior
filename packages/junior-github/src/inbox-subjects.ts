/**
 * The kinds of Inbox items that the GitHub plugin adds. Junior stores each
 * one as `github:<kind>`. The subject id is GitHub's id of the pull request
 * or issue (`databaseId`), which stays the same when the repository is
 * renamed or moved. A pull request's id is also the provider id of the code
 * change, so Junior reads the link and the search title from the code
 * change, and the title and state from the pull request's card.
 */
import type {
  ObjectAnnotation,
  PluginInboxItemSubject,
  PluginInboxViewer,
  PluginInboxSubjectKind,
  PluginInboxSubjectOwner,
} from "@sentry/junior-plugin-api";
import { PULL_REQUEST_ASKS } from "./webhooks/pull-request-next-action.js";

/** The subject kinds of GitHub Inbox items. */
export const GITHUB_INBOX_SUBJECTS = {
  issue: "issue",
  mergeConflict: "merge_conflict",
  pullRequest: "pull_request",
} as const;

/** The action of a merge conflict item that resumes the fixes. */
export const GITHUB_CONFLICT_RESUME = "resume";

// The card lists at most this many requested reviewers.
const CARD_REVIEWER_LIMIT = 5;

/**
 * Say what a dismiss of a pull request's item also changes on GitHub for
 * the viewer: a requested reviewer leaves the reviewers. The requester is
 * on the item too, with no review request. The card's list decides, and a
 * full list may leave out a reviewer past its five, so a full list warns
 * everyone.
 */
function pullRequestDismissNote(
  object: ObjectAnnotation | undefined,
  viewer: PluginInboxViewer,
): string | undefined {
  const handle = viewer.handle?.toLowerCase();
  if (!object || !handle) return undefined;
  const reviewers =
    object.facts?.type === "code_change" ? (object.facts.reviewers ?? []) : [];
  return reviewers.length >= CARD_REVIEWER_LIMIT ||
    reviewers.some((login) => login.toLowerCase() === handle)
    ? "Also removes you from the reviewers on GitHub."
    : undefined;
}

// The assignees of an issue's item are its GitHub assignees, so a dismiss
// by anyone on the item unassigns them there.
function issueDismissNote(): string {
  return "Also unassigns you on GitHub.";
}

// Both kinds use GitHub's pull request id as the subject id. The item
// belongs to the Conversation where a person asked Junior to open the pull
// request: only that opener row has both columns set.
const pullRequestOwner: PluginInboxSubjectOwner = {
  conversationId: "conversation_id",
  subjectId: "pull_request_id",
  table: "junior_github_pull_request_requesters",
};

/** The registered kinds and labels, for the plugin registration. */
export const githubInboxSubjectKinds: PluginInboxSubjectKind[] = [
  // A requested reviewer with a linked account is on the item, also from
  // outside the Conversation. A dismiss removes only the person who
  // dismissed it, and removes them from the requested reviewers when GitHub
  // lists them there.
  {
    codeChange: true,
    assigneeRoles: true,
    dismissNote: pullRequestDismissNote,
    kind: GITHUB_INBOX_SUBJECTS.pullRequest,
    label: "Pull request",
    owner: pullRequestOwner,
    // The requester's next action, stored by the sync.
    ask: {
      ...PULL_REQUEST_ASKS,
      column: "next_action",
      subjectId: "pull_request_id",
      table: "junior_github_pull_requests",
    },
  },
  {
    actions: [
      { icon: "wrench", id: GITHUB_CONFLICT_RESUME, label: "Keep fixing" },
    ],
    ask: { label: "Merge conflict" },
    codeChange: true,
    kind: GITHUB_INBOX_SUBJECTS.mergeConflict,
    label: "Merge conflict",
    owner: pullRequestOwner,
  },
  // An issue that Junior created, for its assignees. It belongs to the
  // Conversation that created the issue: the first to save its card. A
  // dismiss unassigns only the person who dismissed it.
  {
    ask: { label: "Assigned" },
    assigneeRoles: true,
    dismissNote: issueDismissNote,
    kind: GITHUB_INBOX_SUBJECTS.issue,
    label: "Issue",
    owner: "annotation",
    ticket: true,
  },
];

/** The subject of the Inbox item of one issue that Junior created. */
export function issueSubject(issueId: string): PluginInboxItemSubject {
  return { id: issueId, kind: GITHUB_INBOX_SUBJECTS.issue };
}

/** The subject of an Inbox item about one pull request. */
export function pullRequestSubject(
  kind: (typeof GITHUB_INBOX_SUBJECTS)[keyof typeof GITHUB_INBOX_SUBJECTS],
  pullRequestId: string,
): PluginInboxItemSubject {
  return { id: pullRequestId, kind };
}
