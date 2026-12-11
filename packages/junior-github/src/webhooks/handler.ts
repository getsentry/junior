import type { GitHubStatusIncident } from "../github-status.js";
import type { InstallationTokens } from "../installation-tokens.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  PluginCache,
  PluginCodeChanges,
  PluginConversationAnnotations,
  PluginConversationChanges,
  PluginConversationInboxItems,
  PluginLogger,
  PluginRoute,
  EventInput,
  EventPublisher,
  PluginState,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubResponses } from "../installation-http-cache.js";
import type { GitHubDb } from "../db/database.js";
import type { GitHubPullRequestCommitComposition } from "../db/schema.js";
import { applyGitHubPullRequestOutcome } from "../pull-request-outcomes/apply.js";
import { refreshGitHubObjectCache } from "./object-cache.js";
import {
  GITHUB_PULL_REQUEST_OUTCOME_TASK,
  githubPullRequestOutcomeTaskKey,
} from "../pull-request-outcomes/apply-task.js";
import { recordGitHubPullRequestOutcome } from "../pull-request-outcomes/store.js";
import {
  normalizeGitHubIssueItemEvent,
  syncGitHubIssueItem,
} from "./issue-item.js";
import {
  normalizeGitHubPullRequestConversations,
  normalizeGitHubPullRequestOutcome,
} from "./pull-request-outcome.js";
import { normalizeGitHubPullRequestActivity } from "./pull-request-activity.js";
import {
  isCommitCheckEvent,
  loadCheckSuiteFacts,
  parseCheckSuitePublishTargets,
  wantsCommitCheckSuites,
} from "./check-suite.js";
import { checkSuitePullRequestFactsNeed } from "./check-suite-pull-requests.js";
import { startGitHubCommitChecks } from "./commit-checks-task.js";
import { normalizeGitHubEvents } from "./events.js";
import {
  loadGitHubMergeConflictEvents,
  type GitHubPullRequestRef,
} from "./merge-conflict.js";
import { scheduleGitHubPushConflictCheck } from "../merge-conflict-checks/webhooks.js";
import { moveGitHubRepositoryAnnotations } from "./repository-move.js";
import {
  pullRequestActionTargets,
  startPullRequestActionSyncs,
  syncGitHubPullRequestActions,
} from "./pull-request-action.js";
import { requestGitHubReviewersWhenReady } from "./pull-request-ready-reviewers.js";
import { keepDraftThatPersonConverted } from "./pull-request-draft.js";
import {
  withGitHubPullRequestMatchData,
  type GitHubRoleTarget,
} from "./pull-request-match-data.js";
import {
  loadGitHubPullRequestAuthors,
  loadGitHubPullRequestPeople,
  shareCommitPages,
  withGitHubPullRequestPeople,
  type GitHubCommitPageLoader,
  type GitHubPullRequestTarget,
} from "./pull-request-people.js";

/** Verify GitHub's SHA-256 signature against the untouched request body. */
function verifyGitHubSignature(
  body: string,
  signature: string,
  secret: string | undefined,
): boolean {
  if (!secret || !signature.startsWith("sha256=")) return false;
  const actual = Buffer.from(signature);
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  );
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Convert malformed signed bodies into an unusable webhook payload. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** Parse one exact positive GitHub App installation ID. */
function parseInstallationId(value: unknown): number | undefined {
  const parsed =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof parsed === "number" &&
    Number.isSafeInteger(parsed) &&
    parsed > 0
    ? parsed
    : undefined;
}

const pullRequestDeliverySchema = z.object({
  action: z.string().optional(),
  pull_request: z.object({ number: z.number().int().positive() }),
  repository: z.object({ full_name: z.string().min(1) }),
});

// The facts of a pull request delivery, so a log search can say which
// actions GitHub sent for a pull request, such as `enqueued`. Another
// delivery returns nothing.
function pullRequestDeliveryFacts(
  eventName: string,
  body: unknown,
  deliveryId: string,
): Record<string, unknown> | undefined {
  if (eventName !== "pull_request") return undefined;
  const parsed = pullRequestDeliverySchema.safeParse(body);
  if (!parsed.success) return undefined;
  return {
    "app.github.action": parsed.data.action,
    "app.github.delivery_id": deliveryId,
    "app.github.number": parsed.data.pull_request.number,
    "app.github.repository": parsed.data.repository.full_name,
  };
}

/** Read the GitHub App installation that owns one verified webhook payload. */
function webhookInstallationId(body: unknown): number | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const installation = (body as { installation?: unknown }).installation;
  if (
    !installation ||
    typeof installation !== "object" ||
    Array.isArray(installation)
  ) {
    return undefined;
  }
  return parseInstallationId((installation as { id?: unknown }).id);
}

/** The pull request comment data that the feedback reaction needs. */
const feedbackTargetSchema = z.object({
  commentId: z.number(),
  commentKind: z.enum(["conversation", "review", "review_body"]),
  pullRequest: z.number(),
  repo: z.string().min(1),
});
type FeedbackTarget = z.output<typeof feedbackTargetSchema>;

/**
 * Return pull request feedback that the webhook can mark. Only comments and
 * reviews with a body set `commentId`. An approval with a body is also sent
 * as `review.commented`, and the first match marks it once.
 */
function pullRequestFeedbackTarget(
  events: EventInput[],
): FeedbackTarget | undefined {
  for (const event of events) {
    if (!event.eventType.startsWith("pull_request.")) continue;
    const parsed = feedbackTargetSchema.safeParse(event.data);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

/** Create the public, signed GitHub webhook route owned by the plugin. */
export function createGitHubWebhookRoute(args: {
  annotations: PluginConversationAnnotations;
  appIdEnv: string;
  botEmail(): string | undefined;
  /** The plugin cache, whose issue and pull request entries webhooks refresh. */
  cache: PluginCache;
  classifyPullRequestCommits?(input: {
    number: number;
    repositoryFullName: string;
  }): Promise<GitHubPullRequestCommitComposition | undefined>;
  codeChanges: PluginCodeChanges;
  conversationChanges: PluginConversationChanges;
  db: GitHubDb;
  installationId(): string | undefined;
  installationIdEnv: string;
  /**
   * Read a pull request's commits for the `authors` field and the people
   * involved.
   */
  loadPullRequestCommitPages?(
    target: GitHubPullRequestTarget,
  ): Promise<GitHubCommitPageLoader>;
  /** Read open and recent GitHub incidents for failed check suites. */
  loadGitHubIncidents?(): Promise<GitHubStatusIncident[]>;
  /** Read one pull request's history for the merge conflict policy. */
  loadPullRequestConflictHistory?(
    pullRequest: GitHubPullRequestRef,
  ): Promise<unknown>;
  /** Read the stacks that hold one conflicted pull request. */
  loadPullRequestStacks?(pullRequest: GitHubPullRequestRef): Promise<unknown>;
  /** Load a repository role for `openerRole`. */
  loadRepositoryRole?(target: GitHubRoleTarget): Promise<string>;
  /** Linked GitHub login of the user of one Junior identity, if any. */
  loadGitHubLogin?(identityId: string): Promise<string | undefined>;
  /** The people who linked these GitHub logins, by lower-case login. */
  findLinkedIdentityIds(
    logins: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  log?: Pick<PluginLogger, "error" | "info" | "warn">;
  markFeedbackReviewing(input: FeedbackTarget): Promise<void>;
  privateKeyEnv: string;
  events: EventPublisher;
  inboxItems: PluginConversationInboxItems;
  /** Saved GET responses, as in `installationResponses`. */
  responses: GitHubResponses;
  state: PluginState;
  /** Starts the task that applies a failed pull request outcome again. */
  tasks: PluginTaskStarter;
  /** Tokens to reuse, as in `reuseInstallationToken`. */
  tokens?: InstallationTokens | undefined;
  /** Logins from the `trustedAuthors` plugin option. */
  trustedAuthors?: readonly string[];
  webhookSecret(): string | undefined;
}): PluginRoute {
  return {
    method: "POST",
    path: "/api/webhooks/github",
    async handler(request) {
      const rawBody = await request.text();
      const signature = request.headers.get("x-hub-signature-256") ?? "";
      if (!verifyGitHubSignature(rawBody, signature, args.webhookSecret())) {
        return new Response("Unauthorized", { status: 401 });
      }
      const deliveryId = request.headers.get("x-github-delivery");
      const eventName = request.headers.get("x-github-event");
      if (!deliveryId || !eventName) {
        return new Response("Malformed GitHub webhook", { status: 400 });
      }

      const body = parseJson(rawBody);
      const installationId = parseInstallationId(args.installationId());
      if (!installationId) {
        return new Response("GitHub webhook installation is not configured", {
          status: 503,
        });
      }
      if (webhookInstallationId(body) !== installationId) {
        return new Response("Ignored", { status: 202 });
      }
      if (eventName === "push") {
        const scheduled = await scheduleGitHubPushConflictCheck({
          body,
          codeChanges: args.codeChanges,
          now: new Date(),
          state: args.state,
        });
        return new Response(scheduled ? "Accepted" : "Ignored", {
          status: 202,
        });
      }
      if (eventName === "repository") {
        const moved = await moveGitHubRepositoryAnnotations(
          args.annotations,
          body,
        );
        return new Response(moved ? "Accepted" : "Ignored", { status: 202 });
      }
      const delivery = pullRequestDeliveryFacts(eventName, body, deliveryId);
      if (delivery) {
        args.log?.info("github.pull_request.webhook.received", delivery);
      }
      const botEmail = args.botEmail();
      await refreshGitHubObjectCache({
        body,
        botEmail,
        cache: args.cache,
        eventName,
        nowMs: Date.now(),
        objectChanged: async (subject) =>
          await args.annotations.objectChanged(subject),
        state: args.state,
        tasks: args.tasks,
      });
      const pullRequestOutcome =
        eventName === "pull_request"
          ? normalizeGitHubPullRequestOutcome({ body, botEmail })
          : undefined;
      const issueItemEvent =
        eventName === "issues"
          ? normalizeGitHubIssueItemEvent({ body, botEmail })
          : undefined;
      const pullRequestConversations =
        eventName === "pull_request"
          ? normalizeGitHubPullRequestConversations({ body, botEmail })
          : undefined;
      if (pullRequestOutcome) {
        let recordedOutcome:
          | Awaited<ReturnType<typeof applyGitHubPullRequestOutcome>>
          | undefined;
        try {
          recordedOutcome = await applyGitHubPullRequestOutcome({
            codeChanges: args.codeChanges,
            conversationChanges: args.conversationChanges,
            db: args.db,
            log: args.log,
            outcome: pullRequestOutcome,
          });
        } catch (error) {
          // GitHub does not send a failed delivery again. A task applies the
          // whole outcome later, with retries.
          args.log?.warn("GitHub PR outcome write failed; retrying in a task", {
            deliveryId,
            errorType: error instanceof Error ? error.name : "UnknownError",
            number: pullRequestOutcome.number,
            repository: pullRequestOutcome.repositoryFullName,
          });
          await args.tasks.start({
            key: githubPullRequestOutcomeTaskKey(pullRequestOutcome),
            name: GITHUB_PULL_REQUEST_OUTCOME_TASK,
            payload: pullRequestOutcome,
          });
        }
        if (
          recordedOutcome?.applied &&
          !recordedOutcome.commitComposition &&
          pullRequestOutcome.state === "merged" &&
          args.classifyPullRequestCommits
        ) {
          let commitComposition: GitHubPullRequestCommitComposition | undefined;
          try {
            commitComposition = await args.classifyPullRequestCommits({
              number: pullRequestOutcome.number,
              repositoryFullName: pullRequestOutcome.repositoryFullName,
            });
          } catch (error) {
            args.log?.error("GitHub PR commit classification failed", {
              deliveryId,
              errorType: error instanceof Error ? error.name : "UnknownError",
              number: pullRequestOutcome.number,
              repository: pullRequestOutcome.repositoryFullName,
            });
          }
          if (commitComposition) {
            await recordGitHubPullRequestOutcome(args.db, {
              ...pullRequestOutcome,
              commitComposition,
            });
          }
        }
      }
      if (issueItemEvent) {
        await syncGitHubIssueItem({
          annotations: args.annotations,
          event: issueItemEvent,
          findLinkedIdentityIds: args.findLinkedIdentityIds,
          inboxItems: args.inboxItems,
          log: args.log,
        });
      }
      if (pullRequestConversations) {
        await args.codeChanges.associateConversations({
          conversationIds: pullRequestConversations.conversationIds,
          providerId: pullRequestConversations.pullRequestId,
        });
      }
      const pullRequestActivity = normalizeGitHubPullRequestActivity({
        body,
        eventName,
      });
      if (pullRequestActivity) {
        await args.codeChanges.recordActivity(pullRequestActivity);
      }

      const checkSuitePublishTargets =
        eventName === "check_suite"
          ? parseCheckSuitePublishTargets(body)
          : undefined;
      // Each match key read scans every Watch, event automation, and snooze,
      // so one delivery reads the keys of the suite's own events, which it
      // publishes, and of the commit check events, which the commit task
      // publishes and loads values for, once each.
      const readMatchKeys = async (eventTypes: string[]) =>
        checkSuitePublishTargets &&
        args.events.neededMatchKeys &&
        eventTypes.length > 0
          ? await args.events.neededMatchKeys({
              ...checkSuitePublishTargets,
              eventTypes,
            })
          : [];
      const suiteEventTypes = checkSuitePublishTargets?.eventTypes ?? [];
      const [checkSuiteMatchKeys, commitCheckMatchKeys] = await Promise.all([
        readMatchKeys(
          suiteEventTypes.filter((type) => !isCommitCheckEvent(type)),
        ),
        readMatchKeys(suiteEventTypes.filter(isCommitCheckEvent)),
      ]);
      const neededMatchKeys: EventPublisher["neededMatchKeys"] =
        checkSuitePublishTargets
          ? async () => checkSuiteMatchKeys
          : args.events.neededMatchKeys;
      const checkSuiteFacts =
        eventName === "check_suite"
          ? await loadCheckSuiteFacts({
              appIdEnv: args.appIdEnv,
              body,
              installationIdEnv: args.installationIdEnv,
              ...(args.loadGitHubIncidents
                ? { loadGitHubIncidents: args.loadGitHubIncidents }
                : undefined),
              pullRequestFacts:
                checkSuitePullRequestFactsNeed(checkSuiteMatchKeys),
              cache: args.cache,
              log: args.log,
              privateKeyEnv: args.privateKeyEnv,
              responses: args.responses,
              tokens: args.tokens,
            })
          : undefined;
      const hasMatch = args.events.hasMatch;
      const commitPages = args.loadPullRequestCommitPages
        ? shareCommitPages(args.loadPullRequestCommitPages)
        : undefined;
      const events = await withGitHubPullRequestPeople({
        body,
        deliveryId,
        events: await withGitHubPullRequestMatchData({
          body,
          botEmail,
          db: args.db,
          deliveryId,
          events: normalizeGitHubEvents({
            body,
            botEmail,
            ...(checkSuiteFacts ? { checkSuiteFacts } : undefined),
            deliveryId,
            eventName,
            ...(args.trustedAuthors
              ? { trustedAuthors: args.trustedAuthors }
              : undefined),
          }),
          hasMatch,
          ...(commitPages
            ? {
                loadAuthors: async (target: GitHubPullRequestTarget) =>
                  await loadGitHubPullRequestAuthors({
                    loadPage: commitPages(target),
                  }),
              }
            : undefined),
          loadGitHubLogin: args.loadGitHubLogin,
          loadRole: args.loadRepositoryRole,
          log: args.log,
          neededMatchKeys,
        }),
        hasMatch,
        ...(commitPages
          ? {
              load: async (target) =>
                await loadGitHubPullRequestPeople({
                  logins: target.logins,
                  loadPage: commitPages(target),
                }),
            }
          : undefined),
        log: args.log,
      });
      const feedbackTarget = pullRequestFeedbackTarget(events);
      const feedbackHasMatch =
        feedbackTarget && hasMatch ? await hasMatch(events) : false;
      if (feedbackTarget && feedbackHasMatch) {
        try {
          await args.markFeedbackReviewing(feedbackTarget);
        } catch (error) {
          args.log?.error("GitHub pull request feedback reaction failed", {
            commentId: feedbackTarget.commentId,
            deliveryId,
            errorType: error instanceof Error ? error.name : "UnknownError",
            repository: feedbackTarget.repo,
          });
        }
      }
      // GitHub sends no webhook for a new conflict, so check on every other
      // event for a watched pull request. Add these after the feedback
      // reaction, so a Watch that wants only conflicts does not mark a comment.
      events.push(
        ...(await loadGitHubMergeConflictEvents({
          cache: args.cache,
          codeChanges: args.codeChanges,
          db: args.db,
          deliveryId,
          events,
          hasMatch,
          loadConflictHistory: args.loadPullRequestConflictHistory,
          loadStacks: args.loadPullRequestStacks,
          log: args.log,
          pullRequestPayload: eventName === "pull_request" ? body : undefined,
          inboxItems: args.inboxItems,
          publisher: args.events,
          state: args.state,
          tasks: args.tasks,
        })),
      );
      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- Publish in delivery order, so watchers see events in the order they happened.
        await args.events.publish({
          ...event,
          objectType: event.eventType.startsWith("pull_request.")
            ? "code_change"
            : event.eventType.startsWith("issue.")
              ? "task"
              : event.eventType.startsWith("deployment.")
                ? "deployment"
                : "item",
        });
      }
      const env = {
        appIdEnv: args.appIdEnv,
        installationIdEnv: args.installationIdEnv,
        privateKeyEnv: args.privateKeyEnv,
        responses: args.responses,
        tokens: args.tokens,
      };
      await keepDraftThatPersonConverted({
        body,
        eventName,
        state: args.state,
      });
      // Ask for the review of a draft that became ready before the next
      // action reads GitHub, so a pending request comes before the merge.
      await requestGitHubReviewersWhenReady({
        body,
        db: args.db,
        deliveryId,
        env,
        eventName,
        loadGitHubLogin: args.loadGitHubLogin,
        log: args.log,
        state: args.state,
      });
      if (eventName === "check_suite") {
        if (
          await wantsCommitCheckSuites({
            body,
            deliveryId,
            hasMatch,
            matchKeys: commitCheckMatchKeys,
          })
        ) {
          await startGitHubCommitChecks({
            body,
            deliveryId,
            matchKeys: commitCheckMatchKeys,
            nowMs: Date.now(),
            tasks: args.tasks,
          });
        }
      }
      const actionTargets = pullRequestActionTargets(eventName, body);
      await syncGitHubPullRequestActions({
        botEmail,
        cache: args.cache,
        codeChanges: args.codeChanges,
        db: args.db,
        deliveryId,
        env,
        findLinkedIdentityIds: args.findLinkedIdentityIds,
        loadGitHubLogin: args.loadGitHubLogin,
        log: args.log,
        inboxItems: args.inboxItems,
        objectChanged: async (subject) =>
          await args.annotations.objectChanged(subject),
        state: args.state,
        targets: actionTargets.filter((target) => target.now),
        tasks: args.tasks,
      });
      await startPullRequestActionSyncs({
        db: args.db,
        loadGitHubLogin: args.loadGitHubLogin,
        nowMs: Date.now(),
        targets: actionTargets.filter((target) => !target.now),
        tasks: args.tasks,
      });
      if (
        !pullRequestOutcome &&
        !issueItemEvent &&
        !pullRequestConversations &&
        events.length === 0
      ) {
        return new Response("Ignored", { status: 202 });
      }
      return new Response("Accepted", { status: 202 });
    },
  };
}
