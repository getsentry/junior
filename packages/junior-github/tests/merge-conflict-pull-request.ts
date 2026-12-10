/**
 * Pull request 946 of `getsentry/junior` as the merge conflict tests read it
 * and send it in webhooks.
 */
import { signedRequest } from "./plugin-harness";

/** The pull request as the REST API returns it. */
export function pullRequestResponse(input: {
  headSha: string;
  mergeable: boolean | null;
  mergeableState: string;
  updatedAt?: string;
}) {
  return {
    base: { ref: "main" },
    draft: false,
    head: { ref: "feat/idle", sha: input.headSha },
    html_url: "https://github.com/getsentry/junior/pull/946",
    mergeable: input.mergeable,
    mergeable_state: input.mergeableState,
    state: "open",
    updated_at: input.updatedAt ?? "2026-07-02T12:00:00.000Z",
  };
}

/** The pull request as the patch's `PullRequestCards` query reads it. */
export function cardNode(pull: ReturnType<typeof pullRequestResponse>) {
  return {
    additions: 1,
    assignees: { nodes: [] },
    author: { login: "jane" },
    baseRefName: pull.base.ref,
    body: "",
    changedFiles: 1,
    commits: { nodes: [] },
    databaseId: 9460,
    deletions: 1,
    headRefName: pull.head.ref,
    headRefOid: pull.head.sha,
    isDraft: pull.draft,
    isInMergeQueue: false,
    mergeable:
      pull.mergeable === null
        ? "UNKNOWN"
        : pull.mergeable
          ? "MERGEABLE"
          : "CONFLICTING",
    merged: false,
    number: 946,
    reviewRequests: { nodes: [] },
    state: "OPEN",
    title: "feat: Idle",
    updatedAt: pull.updated_at,
    url: pull.html_url,
  };
}

/** A signed `pull_request` webhook for pull request 946. */
export function pullRequestRequest(
  deliveryId: string,
  action: string,
  pull: Omit<ReturnType<typeof pullRequestResponse>, "mergeable"> & {
    mergeable: boolean | null;
  },
): Request {
  return signedRequest({
    deliveryId,
    eventName: "pull_request",
    body: {
      action,
      installation: { id: 456 },
      repository: { full_name: "getsentry/junior", id: 1 },
      pull_request: {
        ...pull,
        created_at: "2026-07-01T12:00:00.000Z",
        id: 9460,
        merged: false,
        number: 946,
        title: "feat: Idle",
        user: { login: "jane" },
      },
    },
  });
}

/** A signed conversation comment on pull request 946. */
export function commentRequest(deliveryId: string): Request {
  return signedRequest({
    deliveryId,
    eventName: "issue_comment",
    body: {
      action: "created",
      installation: { id: 456 },
      repository: { full_name: "getsentry/junior" },
      issue: {
        number: 946,
        pull_request: {
          url: "https://api.github.com/repos/getsentry/junior/pulls/946",
        },
      },
      comment: { body: "Any update?", id: 4001, user: { login: "jane" } },
    },
  });
}
