import type { PluginStartedTaskDefinition } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { gitHubDbSchema } from "../db/database.js";
import { applyGitHubPullRequestOutcome } from "./apply.js";
import {
  type GitHubPullRequestOutcomeInput,
  githubPullRequestOutcomeInputSchema,
} from "./store.js";

export const GITHUB_PULL_REQUEST_OUTCOME_TASK = "applyPullRequestOutcome";

const isoDateSchema = z.iso.datetime().transform((value) => new Date(value));

const pullRequestOutcomePayloadSchema =
  githubPullRequestOutcomeInputSchema.extend({
    closedAt: isoDateSchema.optional(),
    mergedAt: isoDateSchema.optional(),
    openedAt: isoDateSchema,
    updatedAt: isoDateSchema,
  });

export function githubPullRequestOutcomeTaskKey(
  outcome: GitHubPullRequestOutcomeInput,
): string {
  return `pull-request-outcome:${outcome.pullRequestId}:${outcome.state}:${outcome.updatedAt.toISOString()}`;
}

export const githubPullRequestOutcomeTask: PluginStartedTaskDefinition<
  typeof pullRequestOutcomePayloadSchema
> = {
  payload: pullRequestOutcomePayloadSchema,
  async run(ctx) {
    await applyGitHubPullRequestOutcome({
      codeChanges: ctx.codeChanges,
      threadChanges: ctx.threadChanges,
      db: gitHubDbSchema.parse(ctx.db),
      log: ctx.log,
      outcome: ctx.payload,
    });
  },
};
