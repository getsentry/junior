/**
 * The drafts that their requester asked to keep. Code marks a Junior draft
 * ready when nothing holds it (`webhooks/pull-request-draft.ts`), so the
 * request is saved here, where that code reads it. Marking the draft ready
 * drops it.
 */
import type { PluginState } from "@sentry/junior-plugin-api";
import type { GitHubPullRequestTarget } from "../webhooks/pull-request-people.js";

// A kept draft can wait weeks for its requester. After this time, the draft
// rules apply again.
const KEPT_DRAFT_TTL_MS = 60 * 24 * 60 * 60 * 1000;

function keptDraftKey(target: GitHubPullRequestTarget): string {
  return `pull-request-kept-draft:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

/** Save or drop the requester's request to keep a draft. */
export async function setGitHubKeptDraft(
  state: PluginState,
  target: GitHubPullRequestTarget,
  kept: boolean,
): Promise<void> {
  if (kept) await state.set(keptDraftKey(target), true, KEPT_DRAFT_TTL_MS);
  else await state.delete(keptDraftKey(target));
}

/** Return whether the requester asked to keep a draft. */
export async function readGitHubKeptDraft(
  state: PluginState,
  target: GitHubPullRequestTarget,
): Promise<boolean> {
  return (await state.get(keptDraftKey(target))) === true;
}
