import type {
  PluginStartedTaskDefinition,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { issueInstallationToken } from "../credential-support.js";
import { gitHubDbSchema } from "../db/database.js";
import { gitHubTaskWindow } from "../task-windows.js";
import {
  checkSuitePullRequestFactsNeed,
  loadCheckSuitePullRequestFacts,
} from "./check-suite-pull-requests.js";
import { loadCheckWarnings } from "./check-warnings.js";
import {
  checkSuiteWebhookSchema,
  checkWarningsPullRequest,
  normalizeCommitCheckEvents,
  parseCheckSuiteFactsTarget,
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

export const GITHUB_COMMIT_CHECKS_TASK = "publishCommitChecks";

const payloadSchema = z
  .object({
    body: checkSuiteWebhookSchema,
    deliveryId: z.string().min(1),
    matchKeys: z.array(z.string()),
  })
  .strict();

export async function startGitHubCommitChecks(args: {
  body: unknown;
  deliveryId: string;
  matchKeys: readonly string[];
  nowMs: number;
  tasks: PluginTaskStarter;
}): Promise<void> {
  const parsed = checkSuiteWebhookSchema.safeParse(args.body);
  if (!parsed.success) return;
  const { action, check_suite: suite, repository } = parsed.data;
  if (!suite.head_sha) return;
  await args.tasks.start({
    ...gitHubTaskWindow(
      `commit-checks:${repository.full_name}:${suite.head_sha}`,
      args.nowMs,
    ),
    name: GITHUB_COMMIT_CHECKS_TASK,
    payload: {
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
    },
  });
}

export function githubCommitChecksTask(options: {
  botEmail: () => string | undefined;
  env: Omit<GitHubInstallationEnv, "responses" | "tokens">;
}): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      const { body, deliveryId, matchKeys } = ctx.payload;
      const suite = body.check_suite;
      const repository = body.repository;
      if (!suite.head_sha || suite.id === undefined || !suite.conclusion) {
        return;
      }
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
      const need = checkSuitePullRequestFactsNeed(matchKeys);
      const pullRequests = need
        ? parseCheckSuiteFactsTarget(finishedBody, {
            loadPullRequestFacts: true,
          })
        : undefined;
      const pullRequestFactsByNumber =
        need && pullRequests?.loadPullRequestFacts
          ? await loadCheckSuitePullRequestFacts({
              ...env,
              cache: ctx.cache,
              checkSuiteId: pullRequests.checkSuiteId,
              log: ctx.log,
              need,
              owner: pullRequests.owner,
              pullRequestNumbers: pullRequests.pullRequestNumbers,
              repoName: pullRequests.repoName,
              repositoryFullName: pullRequests.repositoryFullName,
            })
          : undefined;
      const warningsPullRequest = await checkWarningsPullRequest({
        body: finishedBody,
        deliveryId,
        hasMatch: ctx.events.hasMatch,
        matchKeys,
      });
      const checkWarnings =
        warningsPullRequest === undefined
          ? undefined
          : await loadCheckWarnings({
              env,
              headSha: suite.head_sha,
              log: ctx.log,
              name: repository.name,
              number: warningsPullRequest,
              owner: repository.owner.login,
            });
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
          checkWarnings,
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
