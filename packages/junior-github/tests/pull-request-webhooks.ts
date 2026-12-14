/**
 * Signed GitHub webhook deliveries for the next-action item tests, all for
 * pull request #946 of getsentry/junior.
 */
import { createHmac } from "node:crypto";
import type { GitHubState } from "./pull-request-action-harness";

let delivery = 0;

export function signedRequest(
  body: Record<string, unknown>,
  eventName: string,
) {
  const rawBody = JSON.stringify({ installation: { id: 456 }, ...body });
  const signature = `sha256=${createHmac("sha256", "test-secret")
    .update(rawBody)
    .digest("hex")}`;
  delivery += 1;
  return new Request("https://example.test/api/webhooks/github", {
    method: "POST",
    headers: {
      "x-github-delivery": `delivery-${delivery}`,
      "x-github-event": eventName,
      "x-hub-signature-256": signature,
    },
    body: rawBody,
  });
}

export const repository = {
  full_name: "getsentry/junior",
  id: 2001,
  name: "junior",
  owner: { login: "getsentry" },
};

export function checkSuiteCompleted(conclusion = "success") {
  return signedRequest(
    {
      action: "completed",
      check_suite: {
        conclusion,
        head_sha: "abcdef1234567890",
        id: 77,
        pull_requests: [
          {
            base: { repo: { id: 2001, name: "junior", url: "u" } },
            number: 946,
          },
        ],
      },
      repository,
    },
    "check_suite",
  );
}

export function reviewSubmitted(
  state: "approved" | "changes_requested" | "commented",
  by: { at?: string; login: string } = { login: "reviewer" },
) {
  return signedRequest(
    {
      action: "submitted",
      pull_request: { number: 946, user: { login: "sentry-junior[bot]" } },
      repository,
      review: { state, submitted_at: by.at, user: { login: by.login } },
    },
    "pull_request_review",
  );
}

/**
 * A conversation comment, or a review comment reply, on the pull request.
 * GitHub keeps it, as a comment or as a review that holds the reply.
 */
export function commented(
  github: GitHubState,
  eventName: "issue_comment" | "pull_request_review_comment",
  by: { at: string; login: string },
) {
  const comment = {
    body: "Reply",
    created_at: by.at,
    id: delivery + 1,
    user: { login: by.login },
  };
  if (eventName === "issue_comment") {
    (github.comments ??= []).push(by);
  } else {
    // GitHub keeps a reply as a comment-only review that holds only it.
    github.reviews.push({
      body: "",
      comments: [comment.id],
      id: comment.id,
      state: "COMMENTED",
      submitted_at: by.at,
      user: { login: by.login },
    });
  }
  return signedRequest(
    eventName === "issue_comment"
      ? {
          action: "created",
          comment,
          issue: { number: 946, pull_request: {} },
          repository,
        }
      : {
          action: "created",
          comment,
          pull_request: { number: 946 },
          repository,
        },
    eventName,
  );
}

/** GitHub asks one person for their review, and shows it on the timeline. */
export function reviewRequested(
  github: GitHubState,
  login: string,
  at: string,
) {
  (github.reviewRequests ??= []).push({ at, login });
  return signedRequest(
    {
      action: "review_requested",
      pull_request: { number: 946, user: { login: "sentry-junior[bot]" } },
      repository,
      requested_reviewer: { login },
      sender: { login: "sentry-junior[bot]" },
    },
    "pull_request",
  );
}

export function pullRequestAction(
  action: string,
  merged = false,
  /** The reviewer of a `review_requested` event. */
  requestedReviewer?: string,
  /** The `changes` of an `edited` event. */
  changes?: Record<string, unknown>,
  sender: { login: string; type: string } = { login: "someone", type: "User" },
) {
  return signedRequest(
    {
      action,
      ...(changes ? { changes } : undefined),
      ...(requestedReviewer
        ? { requested_reviewer: { login: requestedReviewer } }
        : undefined),
      pull_request: {
        body: "Implemented by Junior",
        closed_at: action === "closed" ? "2026-07-03T12:00:00.000Z" : null,
        created_at: "2026-07-01T12:00:00.000Z",
        id: 1001,
        merged,
        merged_at: merged ? "2026-07-03T12:00:00.000Z" : null,
        number: 946,
        updated_at: "2026-07-03T12:00:00.000Z",
        user: { login: "sentry-junior[bot]" },
      },
      repository,
      sender,
    },
    "pull_request",
  );
}
