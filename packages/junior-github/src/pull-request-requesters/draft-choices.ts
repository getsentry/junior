/**
 * What the requester chose for a Junior draft once its required checks
 * pass. Code finishes Junior's drafts (`webhooks/pull-request-draft.ts`), so
 * the choice is saved here, where that code reads it. With no choice, code
 * owners and AGENTS.md decide.
 */
import type { PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubPullRequestTarget } from "../webhooks/pull-request-people.js";

/**
 * `keep_draft` also keeps it after the requester approves. `leave`: a person
 * converted it to a draft, so code does nothing with it.
 */
const draftChoiceSchema = z.enum(["keep_draft", "leave", "mark_ready"]);
export type GitHubDraftChoice = z.output<typeof draftChoiceSchema>;

// A draft can wait weeks for its requester. After this time, the default
// rules apply again.
const DRAFT_CHOICE_TTL_MS = 60 * 24 * 60 * 60 * 1000;

function draftChoiceKey(target: GitHubPullRequestTarget): string {
  return `pull-request-draft-choice:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

/** Save the requester's choice for a draft, or drop it. */
export async function setGitHubDraftChoice(
  state: PluginState,
  target: GitHubPullRequestTarget,
  choice: GitHubDraftChoice | undefined,
): Promise<void> {
  if (choice)
    await state.set(draftChoiceKey(target), choice, DRAFT_CHOICE_TTL_MS);
  else await state.delete(draftChoiceKey(target));
}

/** Return the requester's choice for a draft. */
export async function readGitHubDraftChoice(
  state: PluginState,
  target: GitHubPullRequestTarget,
): Promise<GitHubDraftChoice | undefined> {
  return draftChoiceSchema.safeParse(await state.get(draftChoiceKey(target)))
    .data;
}
