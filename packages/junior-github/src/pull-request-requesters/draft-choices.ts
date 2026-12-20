import type { PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubPullRequestTarget } from "../webhooks/pull-request-people.js";

const draftChoiceSchema = z.enum(["keep_draft", "leave", "mark_ready"]);
export type GitHubDraftChoice = z.output<typeof draftChoiceSchema>;

const DRAFT_CHOICE_TTL_MS = 60 * 24 * 60 * 60 * 1000;

function draftChoiceKey(target: GitHubPullRequestTarget): string {
  return `pull-request-draft-choice:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

export async function setGitHubDraftChoice(
  state: PluginState,
  target: GitHubPullRequestTarget,
  choice: GitHubDraftChoice | undefined,
): Promise<void> {
  if (choice)
    await state.set(draftChoiceKey(target), choice, DRAFT_CHOICE_TTL_MS);
  else await state.delete(draftChoiceKey(target));
}

export async function readGitHubDraftChoice(
  state: PluginState,
  target: GitHubPullRequestTarget,
): Promise<GitHubDraftChoice | undefined> {
  return draftChoiceSchema.safeParse(await state.get(draftChoiceKey(target)))
    .data;
}
