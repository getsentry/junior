import type { PluginState } from "@sentry/junior-plugin-api";
import pLimit from "p-limit";

const REQUESTED_TTL_MS = 60 * 60 * 1000;
const STATE_CALLS = 5;

interface PullRequestTarget {
  number: number;
  repositoryFullName: string;
}

function requestedKey(target: PullRequestTarget, login: string): string {
  return `pull-request-review-requested:${target.repositoryFullName.toLowerCase()}#${target.number}:${login.toLowerCase()}`;
}

export async function markGitHubReviewRequested(
  state: PluginState,
  target: PullRequestTarget,
  login: string,
): Promise<void> {
  await state.set(requestedKey(target, login), true, REQUESTED_TTL_MS);
}

export async function readGitHubReviewRequested(
  state: PluginState,
  target: PullRequestTarget,
  logins: readonly string[],
): Promise<string[]> {
  const saved = await pLimit(STATE_CALLS).map(logins, async (login) =>
    (await state.get(requestedKey(target, login))) === true
      ? [login.toLowerCase()]
      : [],
  );
  return saved.flat();
}

export async function dropGitHubReviewRequested(
  state: PluginState,
  target: PullRequestTarget,
  logins: readonly string[],
): Promise<void> {
  await pLimit(STATE_CALLS).map(
    logins,
    async (login) => await state.delete(requestedKey(target, login)),
  );
}
