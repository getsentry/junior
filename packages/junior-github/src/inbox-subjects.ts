/**
 * The kinds of Inbox items that the GitHub plugin adds. Junior stores each
 * one as `github:<kind>`. The subject id is GitHub's id of the pull request
 * or issue (`databaseId`), which stays the same when the repository is
 * renamed or moved. A pull request's id is also the provider id of the code
 * change, so Junior reads the link and the search title from the code
 * change, and the title and state from the pull request's card.
 */
import type {
  PluginInboxItemSubject,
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
  // dismissed it.
  {
    codeChange: true,
    assigneeRoles: true,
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
  // dismiss removes only the person who dismissed it.
  {
    ask: { label: "Assigned" },
    assigneeRoles: true,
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
