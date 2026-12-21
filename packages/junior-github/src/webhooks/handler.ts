import type { GitHubStatusIncident } from "../github-status.js";
import type { InstallationTokens } from "../installation-tokens.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  PluginCache,
  PluginCodeChanges,
  PluginThreadAnnotations,
  PluginThreadChanges,
  PluginThreadInboxItems,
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
import { gitHubPullRequestResource } from "../events/pull-request.js";
import {
  type GitHubAuthorTarget,
  startGitHubAuthoredEvents,
  withGitHubAuthorEmails,
} from "./author-emails.js";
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

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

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

const feedbackTargetSchema = z.object({
  commentId: z.number(),
  commentKind: z.enum(["conversation", "review", "review_body"]),
  pullRequest: z.number(),
  repo: z.string().min(1),
});
type FeedbackTarget = z.output<typeof feedbackTargetSchema>;

function pullRequestFeedbackTarget(
  events: EventInput[],
):
  | { event: EventInput; events: EventInput[]; target: FeedbackTarget }
  | undefined {
  for (const event of events) {
    if (!event.eventType.startsWith("pull_request.")) continue;
    const parsed = feedbackTargetSchema.safeParse(event.data);
    if (!parsed.success) continue;
    const { identifier } = gitHubPullRequestResource({
      number: parsed.data.pullRequest,
      repo: parsed.data.repo,
    });
    return {
      event,
      events: events.filter((candidate) => candidate.identifier === identifier),
      target: parsed.data,
    };
  }
  return undefined;
}

function withObjectType(event: EventInput): EventInput {
  return {
    ...event,
    objectType: event.eventType.startsWith("pull_request.")
      ? "code_change"
      : event.eventType.startsWith("issue.")
        ? "task"
        : event.eventType.startsWith("deployment.")
          ? "deployment"
          : "item",
  };
}

export function createGitHubWebhookRoute(args: {
  annotations: PluginThreadAnnotations;
  appIdEnv: string;
  botEmail(): string | undefined;
  cache: PluginCache;
  classifyPullRequestCommits?(input: {
    number: number;
    repositoryFullName: string;
  }): Promise<GitHubPullRequestCommitComposition | undefined>;
  codeChanges: PluginCodeChanges;
  threadChanges: PluginThreadChanges;
  db: GitHubDb;
  installationId(): string | undefined;
  installationIdEnv: string;
  loadPullRequestCommitPages?(
    target: GitHubPullRequestTarget,
  ): Promise<GitHubCommitPageLoader>;
  loadGitHubIncidents?(): Promise<GitHubStatusIncident[]>;
  loadPullRequestConflictHistory?(
    pullRequest: GitHubPullRequestRef,
  ): Promise<unknown>;
  loadPullRequestStacks?(pullRequest: GitHubPullRequestRef): Promise<unknown>;
  loadRepositoryRole?(target: GitHubRoleTarget): Promise<string>;
  loadVerifiedEmails?(target: GitHubAuthorTarget): Promise<string[]>;
  loadGitHubLogin?(identityId: string): Promise<string | undefined>;
  findLinkedIdentityIds(
    logins: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  log?: Pick<PluginLogger, "error" | "info" | "warn">;
  markFeedbackReviewing(input: FeedbackTarget): Promise<void>;
  privateKeyEnv: string;
  events: EventPublisher;
  inboxItems: PluginThreadInboxItems;
  responses: GitHubResponses;
  state: PluginState;
  tasks: PluginTaskStarter;
  tokens?: InstallationTokens | undefined;
  trustedAuthors?: readonly string[];
  webhookSecret(): string | undefined;
}): PluginRoute {
  const withAuthors = async (
    events: EventInput[],
    deliveryId: string,
  ): Promise<EventInput[]> => {
    if (!args.loadVerifiedEmails) return events;
    try {
      return await withGitHubAuthorEmails({
        events,
        hasMatch: args.events.hasMatch,
        load: args.loadVerifiedEmails,
      });
    } catch (error) {
      args.log?.warn("GitHub author lookup failed; retrying in a task", {
        deliveryId,
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      await startGitHubAuthoredEvents({
        deliveryId,
        events: events.map(withObjectType),
        tasks: args.tasks,
      });
      return [];
    }
  };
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
            threadChanges: args.threadChanges,
            db: args.db,
            log: args.log,
            outcome: pullRequestOutcome,
          });
        } catch (error) {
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
        await args.codeChanges.associateThreads({
          threadIds: pullRequestConversations.threadIds,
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
      const normalized = await withGitHubPullRequestPeople({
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
      const events = await withAuthors(normalized, deliveryId);
      const feedback = pullRequestFeedbackTarget(events);
      if (
        feedback &&
        (await hasMatch?.(feedback.events)) &&
        (await args.events.acceptsAuthor?.(feedback.event))
      ) {
        try {
          await args.markFeedbackReviewing(feedback.target);
        } catch (error) {
          args.log?.error("GitHub pull request feedback reaction failed", {
            commentId: feedback.target.commentId,
            deliveryId,
            errorType: error instanceof Error ? error.name : "UnknownError",
            repository: feedback.target.repo,
          });
        }
      }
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
      const unpublished: EventInput[] = [];
      for (const event of events.map(withObjectType)) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- Publish in delivery order, so watchers see events in the order they happened.
          await args.events.publish(event);
        } catch (error) {
          if (!event.author) throw error;
          args.log?.warn("GitHub event failed; retrying in a task", {
            deliveryId,
            errorType: error instanceof Error ? error.name : "UnknownError",
            eventType: event.eventType,
          });
          unpublished.push(event);
        }
      }
      if (unpublished.length > 0) {
        await startGitHubAuthoredEvents({
          deliveryId,
          events: unpublished,
          tasks: args.tasks,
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
