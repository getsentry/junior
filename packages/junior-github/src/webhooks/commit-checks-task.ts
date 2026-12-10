/**
 * Commit check events for a burst of check suites. The suite webhooks of one
 * commit in a 5 s window share one read of its suites, 5 s after the window
 * ends, so each suite of the window shows as finished. A suite that GitHub
 * still shows running publishes nothing here: its own webhook starts a task.
 */
import type {
  PluginStartedTaskDefinition,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { issueInstallationToken } from "../credential-support.js";
import { gitHubDbSchema } from "../db/database.js";
import type { GitHubCheckSuitePullRequestFacts } from "./check-suite-pull-requests.js";
import {
  checkSuiteWebhookSchema,
  normalizeCommitCheckEvents,
} from "./check-suite.js";
import { loadFinishedCheckSuites } from "./commit-check-suites.js";
import {
  type GitHubInstallationEnv,
  loadPullRequestCommitPages,
  loadRepositoryRole,
} from "./installation-requests.js";
import { linkedGitHubLogin } from "../tool-support/attribution.js";
import { withGitHubPullRequestMatchData } from "./pull-request-match-data.js";
import {
  loadGitHubPullRequestAuthors,
  shareCommitPages,
} from "./pull-request-people.js";

/** Plugin task that publishes the commit check events of one commit. */
export const GITHUB_COMMIT_CHECKS_TASK = "publishCommitChecks";

const WINDOW_SECONDS = 5;

const payloadSchema = z
  .object({
    /** The webhook of the first suite in the window. */
    body: checkSuiteWebhookSchema,
    deliveryId: z.string().min(1),
    /** The keys that the webhook read for the suite's events. */
    matchKeys: z.array(z.string()),
    /** Pull request match fields that the webhook loaded, by number. */
    pullRequestFactsByNumber: z
      .record(
        z.string(),
        z.object({
          isDraft: z.boolean().exactOptional(),
          openerEmail: z.string().exactOptional(),
          openerUsername: z.string().exactOptional(),
        }),
      )
      .optional(),
  })
  .strict();

/** Start the commit check task of one check suite webhook. */
export async function startGitHubCommitChecks(args: {
  body: unknown;
  deliveryId: string;
  matchKeys: readonly string[];
  nowMs: number;
  pullRequestFactsByNumber:
    | Record<number, GitHubCheckSuitePullRequestFacts>
    | undefined;
  tasks: PluginTaskStarter;
}): Promise<void> {
  const parsed = checkSuiteWebhookSchema.safeParse(args.body);
  if (!parsed.success) return;
  const { action, check_suite: suite, repository } = parsed.data;
  if (!suite.head_sha) return;
  const windowMs = WINDOW_SECONDS * 1000;
  const window = Math.floor(args.nowMs / windowMs);
  const untilWindowEndMs = (window + 1) * windowMs - args.nowMs;
  await args.tasks.start({
    delaySeconds: Math.ceil(untilWindowEndMs / 1000) + WINDOW_SECONDS,
    key: `commit-checks:${repository.full_name}:${suite.head_sha}:${window}`,
    name: GITHUB_COMMIT_CHECKS_TASK,
    payload: {
      // The queue message keeps only what the events read.
      body: {
        action,
        check_suite: suite,
        repository: {
          full_name: repository.full_name,
          id: repository.id,
          name: repository.name,
          owner: { login: repository.owner.login },
        },
      },
      deliveryId: args.deliveryId,
      matchKeys: [...args.matchKeys],
      ...(args.pullRequestFactsByNumber && {
        pullRequestFactsByNumber: args.pullRequestFactsByNumber,
      }),
    },
  });
}

/**
 * Read the check suites of the commit and publish its commit check events.
 * The events name the suite that GitHub lists as the last to finish, which
 * can be a later suite of the window than the one that started the task. A
 * failed read throws, and the queue runs the task again.
 */
export function githubCommitChecksTask(options: {
  botEmail: () => string | undefined;
  env: Omit<GitHubInstallationEnv, "responses" | "tokens">;
}): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      const { body, deliveryId, matchKeys, pullRequestFactsByNumber } =
        ctx.payload;
      const suite = body.check_suite;
      const repository = body.repository;
      if (!suite.head_sha || suite.id === undefined || !suite.conclusion) {
        return;
      }
      // A started task has no HTTP cache, so reads go to GitHub.
      const env = { ...options.env, tokens: new Map() };
      const token = await issueInstallationToken({
        ...env,
        permissions: { checks: "read" },
        repositories: [repository.name],
      });
      const read = await loadFinishedCheckSuites({
        checkSuiteConclusion: suite.conclusion,
        checkSuiteId: suite.id,
        headSha: suite.head_sha,
        owner: repository.owner.login,
        repoName: repository.name,
        token: token.token,
      });
      if (!read) return;
      const latest = read.latest;
      const finishedBody = latest
        ? {
            ...body,
            check_suite: {
              ...suite,
              app: latest.app,
              conclusion: latest.conclusion,
              id: latest.id,
              latest_check_runs_count: latest.latest_check_runs_count,
            },
          }
        : body;
      const commitPages = shareCommitPages(
        async (pullRequest) =>
          await loadPullRequestCommitPages(env, pullRequest),
      );
      const events = await withGitHubPullRequestMatchData({
        body: finishedBody,
        botEmail: options.botEmail(),
        db: gitHubDbSchema.parse(ctx.db),
        deliveryId,
        events: normalizeCommitCheckEvents(deliveryId, finishedBody, {
          finishedCheckSuites: read.finished,
          ...(pullRequestFactsByNumber && { pullRequestFactsByNumber }),
        }),
        hasMatch: ctx.events.hasMatch,
        loadAuthors: async (target) =>
          await loadGitHubPullRequestAuthors({
            loadPage: commitPages(target),
          }),
        loadGitHubLogin: async (identityId) =>
          linkedGitHubLogin((await ctx.users.readIdentity(identityId))?.user),
        loadRole: async (target) =>
          await loadRepositoryRole(env, ctx.cache, target),
        log: ctx.log,
        neededMatchKeys: async () => matchKeys,
      });
      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- Publish in order.
        await ctx.events.publish({ ...event, objectType: "code_change" });
      }
    },
  };
}
