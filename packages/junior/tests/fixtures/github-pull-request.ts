/**
 * Pull request #1592 of `getsentry/junior`, which Junior opens in the ask
 * tests.
 */

// GitHub's id of the pull request, which names its Inbox item.
export const PULL_ID = "1592000";
export const BOT = "sentry-junior[bot]";

/** The pull request in a `pull_request` webhook. */
export function pullRequest(body: string, merged: boolean, updatedAt: string) {
  return {
    body,
    closed_at: merged ? updatedAt : null,
    created_at: "2026-07-01T12:00:00.000Z",
    draft: false,
    id: Number(PULL_ID),
    merged,
    merged_at: merged ? updatedAt : null,
    number: 1592,
    title: "fix: Check",
    updated_at: updatedAt,
    user: { login: BOT },
  };
}
