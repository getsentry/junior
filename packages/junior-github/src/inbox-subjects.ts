import type {
  PluginInboxItemSubject,
  PluginInboxSubjectKind,
  PluginInboxSubjectOwner,
} from "@sentry/junior-plugin-api";
import { PULL_REQUEST_ASKS } from "./webhooks/pull-request-next-action.js";

export const GITHUB_INBOX_SUBJECTS = {
  issue: "issue",
  mergeConflict: "merge_conflict",
  pullRequest: "pull_request",
} as const;

export const GITHUB_CONFLICT_RESUME = "resume";

const pullRequestOwner: PluginInboxSubjectOwner = {
  threadId: "conversation_id",
  subjectId: "pull_request_id",
  table: "junior_github_pull_request_requesters",
};

export const githubInboxSubjectKinds: PluginInboxSubjectKind[] = [
  {
    codeChange: true,
    assigneeRoles: true,
    kind: GITHUB_INBOX_SUBJECTS.pullRequest,
    label: "Pull request",
    owner: pullRequestOwner,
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
  {
    ask: { label: "Assigned" },
    assigneeRoles: true,
    kind: GITHUB_INBOX_SUBJECTS.issue,
    label: "Issue",
    owner: "annotation",
  },
];

export function issueSubject(issueId: string): PluginInboxItemSubject {
  return { id: issueId, kind: GITHUB_INBOX_SUBJECTS.issue };
}

export function pullRequestSubject(
  kind: (typeof GITHUB_INBOX_SUBJECTS)[keyof typeof GITHUB_INBOX_SUBJECTS],
  pullRequestId: string,
): PluginInboxItemSubject {
  return { id: pullRequestId, kind };
}
