import type { PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubPullRequestTarget } from "../webhooks/pull-request-people.js";

const DRAFT_REVIEWERS_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const reviewersSchema = z.array(z.string().min(1)).min(1);

function draftReviewersKey(target: GitHubPullRequestTarget): string {
  return `pull-request-draft-reviewers:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

export async function saveGitHubDraftReviewers(
  state: PluginState,
  target: GitHubPullRequestTarget,
  reviewers: string[],
): Promise<void> {
  await state.set(
    draftReviewersKey(target),
    reviewersSchema.parse(reviewers),
    DRAFT_REVIEWERS_TTL_MS,
  );
}

export async function readGitHubDraftReviewers(
  state: PluginState,
  target: GitHubPullRequestTarget,
): Promise<string[] | undefined> {
  const saved = await state.get(draftReviewersKey(target));
  return saved === undefined ? undefined : reviewersSchema.parse(saved);
}
