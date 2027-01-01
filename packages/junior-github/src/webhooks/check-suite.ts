import type {
  EventInput,
  EventPublisher,
  PluginCache,
  PluginLogger,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  githubRequest,
  issueInstallationToken,
} from "../credential-support.js";
import type { GitHubResponses } from "../installation-http-cache.js";
import type { GitHubStatusIncident } from "../github-status.js";
import type { InstallationTokens } from "../installation-tokens.js";
import { gitHubPullRequestResource } from "../events/pull-request.js";
import { gitHubRepositoryResource } from "../events/repository.js";
import {
  gitHubCommitShaDataSchema,
  gitHubRepoDataSchema,
} from "../events/scope.js";
import {
  definedValues,
  gitHubEventKey,
  pullRequestTargets,
} from "./event-targets.js";
import {
  type FinishedCheckSuites,
  PASSING_SUITE_CONCLUSIONS,
} from "./commit-check-suites.js";
import { oneLineLabel } from "./one-line-label.js";
import {
  checkWarningsKey,
  checkWarningsText,
  type GitHubCheckWarning,
} from "./check-warnings.js";
import { logFailOpenFailure } from "./fail-open-log.js";
import {
  CHECK_SUITE_PULL_REQUEST_MATCH_KEYS,
  type GitHubCheckSuitePullRequestFacts,
  loadCheckSuitePullRequestFacts,
} from "./check-suite-pull-requests.js";

const LATE_MATCH_KEYS = new Set([
  ...CHECK_SUITE_PULL_REQUEST_MATCH_KEYS,
  "authors",
]);

const checkRunRepoRefSchema = z
  .object({
    id: z.number(),
    name: z.string().min(1),
    url: z.string().min(1),
  })
  .passthrough();

const checkRunPullRequestSideSchema = z
  .object({
    ref: z.string().optional(),
    repo: checkRunRepoRefSchema,
    sha: z.string().optional(),
  })
  .passthrough();

const checkRunPullRequestSchema = z
  .object({
    base: checkRunPullRequestSideSchema,
    head: checkRunPullRequestSideSchema.optional(),
    id: z.number().optional(),
    number: z.number(),
    url: z.string().optional(),
  })
  .passthrough();

const repositorySchema = z
  .object({
    full_name: z.string().min(1),
    id: z.number(),
    name: z.string().min(1),
    owner: z.object({ login: z.string().min(1) }).passthrough(),
  })
  .passthrough();

export const checkSuiteWebhookSchema = z.object({
  action: z.string(),
  check_suite: z.object({
    app: z
      .object({
        name: z.string().optional().nullable(),
        slug: z.string().optional().nullable(),
      })
      .optional()
      .nullable(),
    conclusion: z.string().optional().nullable(),
    head_branch: z.string().optional().nullable(),
    head_sha: z.string().optional(),
    id: z.number().optional(),
    latest_check_runs_count: z.number().optional().nullable(),
    pull_requests: z.array(checkRunPullRequestSchema),
  }),
  repository: repositorySchema,
});

const checkRunsListResponseSchema = z
  .object({
    check_runs: z.array(z.unknown()).optional(),
  })
  .passthrough();

function isCheckSuiteRepositoryPullRequest(
  pullRequest: z.infer<typeof checkRunPullRequestSchema>,
  repositoryId: number,
): boolean {
  return pullRequest.base.repo.id === repositoryId;
}

const MERGE_QUEUE_BRANCH = /^gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]{40}$/;

function isStalePullRequestSuite(
  pullRequest: z.infer<typeof checkRunPullRequestSchema>,
  suiteHeadSha: string | undefined,
): boolean {
  const headSha = pullRequest.head?.sha;
  return Boolean(headSha && suiteHeadSha && headSha !== suiteHeadSha);
}

function checkSuiteTargetPullRequests(
  data: z.infer<typeof checkSuiteWebhookSchema>,
): Array<{ headRef?: string | undefined; number: number; stale: boolean }> {
  const suite = data.check_suite;
  const failed =
    checkSuiteEventType(suite.conclusion) === "pull_request.checks.failed";
  const attached = suite.pull_requests
    .filter((pullRequest) =>
      isCheckSuiteRepositoryPullRequest(pullRequest, data.repository.id),
    )
    .map((pullRequest) => ({
      headRef: pullRequest.head?.ref,
      number: pullRequest.number,
      stale: isStalePullRequestSuite(pullRequest, suite.head_sha),
    }))
    .filter((pullRequest) => failed || !pullRequest.stale);
  if (attached.length > 0 || !failed) {
    return attached;
  }
  const queued = MERGE_QUEUE_BRANCH.exec(suite.head_branch ?? "")?.[1];
  return queued ? [{ number: Number(queued), stale: true }] : [];
}

type CheckSuiteEventType =
  | "pull_request.checks.completed"
  | "pull_request.checks.failed"
  | "pull_request.checks.passed"
  | "pull_request.checks.recovered"
  | "pull_request.checks.warned";

const CHECKS_COMPLETED = "pull_request.checks.completed";
const CHECKS_PASSED = "pull_request.checks.passed";

const CHECKS_WARNED = "pull_request.checks.warned";

const COMMIT_CHECK_EVENTS = new Set<string>([
  CHECKS_COMPLETED,
  CHECKS_PASSED,
  CHECKS_WARNED,
]);

export function isCommitCheckEvent(eventType: string): boolean {
  return COMMIT_CHECK_EVENTS.has(eventType);
}

function checkSuiteEventType(
  conclusion: string | null | undefined,
): "pull_request.checks.failed" | "pull_request.checks.recovered" | undefined {
  if (conclusion === "failure" || conclusion === "timed_out") {
    return "pull_request.checks.failed";
  }
  if (conclusion === "success") {
    return "pull_request.checks.recovered";
  }
  return undefined;
}

function checkSuiteEventTypes(
  conclusion: string | null | undefined,
): CheckSuiteEventType[] {
  if (!conclusion) return [];
  const eventType = checkSuiteEventType(conclusion);
  const eventTypes: CheckSuiteEventType[] = eventType ? [eventType] : [];
  if (PASSING_SUITE_CONCLUSIONS.has(conclusion)) {
    eventTypes.push(CHECKS_PASSED);
  }
  eventTypes.push(CHECKS_COMPLETED, CHECKS_WARNED);
  return eventTypes;
}

const FAILING_CHECK_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
]);

export type GitHubFailingCheck = {
  checkRunId: number;
  conclusion: string;
  htmlUrl?: string;
  name: string;
};

export type GitHubCheckSuiteFacts = {
  checkWarnings?: GitHubCheckWarning[] | undefined;
  failingChecks?: GitHubFailingCheck[];
  githubIncidents?: GitHubStatusIncident[];
  finishedCheckSuites?: FinishedCheckSuites;
  pullRequestFactsByNumber?: Record<number, GitHubCheckSuitePullRequestFacts>;
};

function buildCheckSuiteUrl(args: {
  checkSuiteId: number;
  headSha: string;
  repo: string;
}): string {
  return `https://github.com/${args.repo}/commit/${args.headSha}/checks?check_suite_id=${args.checkSuiteId}`;
}

function checkSuiteHeadBranch(
  value: string | null | undefined,
): string | undefined {
  const branch = value?.trim();
  return branch ? branch : undefined;
}

const checkSuiteEventDataSchema = z
  .object({
    repo: gitHubRepoDataSchema,
    pullRequest: z.number().optional(),
    url: z.string().min(1).optional(),
    commitSha: gitHubCommitShaDataSchema.optional(),
    suiteConclusion: z.string().min(1),
    isDraft: z.boolean().optional(),
    openerUsername: z.string().min(1).optional(),
    openerEmail: z.string().min(1).optional(),
    headBranch: z.string().min(1).optional(),
    checkSuiteId: z.number().optional(),
    checkSuiteUrl: z.string().min(1).optional(),
    appName: z.string().min(1).optional(),
    latestCheckRunsCount: z.number().optional(),
    failingChecks: z
      .array(
        z
          .object({
            conclusion: z.string(),
            htmlUrl: z.string().optional(),
            checkRunId: z.number(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export function buildCheckSuiteEvent(args: {
  appName?: string | undefined;
  openerEmail?: string;
  openerUsername?: string;
  checkSuiteId?: number | undefined;
  checkWarnings?: GitHubCheckWarning[] | undefined;
  deliveryId: string;
  eventType: CheckSuiteEventType;
  finishedCheckSuites?: FinishedCheckSuites | undefined;
  failingChecks?: GitHubFailingCheck[] | undefined;
  githubIncidents?: GitHubStatusIncident[] | undefined;
  headBranch?: string;
  headSha?: string | undefined;
  isDraft?: boolean;
  latestCheckRunsCount?: number | undefined;
  pullRequestNumber?: number;
  repo: string;
  suiteConclusion: string;
}): EventInput {
  const pullRequestNumber = args.pullRequestNumber;
  const resource =
    pullRequestNumber === undefined
      ? gitHubRepositoryResource({ repo: args.repo })
      : gitHubPullRequestResource({
          number: pullRequestNumber,
          repo: args.repo,
        });
  const shortSha = args.headSha?.slice(0, 12);
  const failingChecks = (args.failingChecks ?? []).slice(0, 12);
  const failingCount = failingChecks.length;
  const checkWarnings =
    args.eventType === CHECKS_WARNED ? (args.checkWarnings ?? []) : [];
  const branchSuffix = args.headBranch ? ` on ${args.headBranch}` : "";
  const incidents =
    args.eventType === "pull_request.checks.failed"
      ? (args.githubIncidents ?? [])
      : [];
  const incidentSuffix =
    incidents.length > 0
      ? ` githubstatus.com lists ${incidents.length} open or recent GitHub incident${incidents.length === 1 ? "" : "s"}.`
      : "";
  const shaSuffix = shortSha ? ` for ${shortSha}` : "";
  const trustedSummary =
    args.eventType === "pull_request.checks.failed"
      ? `${resource.label} checks failed${failingCount > 0 ? ` (${failingCount})` : ""}${shaSuffix}${branchSuffix}.${incidentSuffix}`
      : args.eventType === CHECKS_PASSED
        ? `${resource.label} all check suites passed${shaSuffix}${branchSuffix}.`
        : args.eventType === CHECKS_COMPLETED
          ? `${resource.label} all check suites finished${shaSuffix}${branchSuffix}: ${args.finishedCheckSuites?.passing ?? 0} of ${args.finishedCheckSuites?.count ?? 0} passed.`
          : args.eventType === CHECKS_WARNED
            ? `${resource.label} checks finished with ${checkWarnings.length} warning${checkWarnings.length === 1 ? "" : "s"} on files${shaSuffix}${branchSuffix}.`
            : `${resource.label} check suite recovered${shaSuffix}${branchSuffix}.`;

  const data = checkSuiteEventDataSchema.parse(
    definedValues({
      repo: args.repo,
      pullRequest: pullRequestNumber,
      url:
        pullRequestNumber &&
        `https://github.com/${args.repo}/pull/${pullRequestNumber}`,
      commitSha: gitHubCommitShaDataSchema.safeParse(args.headSha).data,
      suiteConclusion: args.suiteConclusion,
      isDraft: args.isDraft,
      openerUsername: args.openerUsername,
      openerEmail: args.openerEmail,
      headBranch: args.headBranch,
      checkSuiteId: args.checkSuiteId,
      checkSuiteUrl:
        args.checkSuiteId !== undefined && args.headSha
          ? buildCheckSuiteUrl({
              checkSuiteId: args.checkSuiteId,
              headSha: args.headSha,
              repo: args.repo,
            })
          : undefined,
      appName: args.appName ? oneLineLabel(args.appName, 120) : undefined,
      latestCheckRunsCount: args.latestCheckRunsCount,
      failingChecks:
        args.eventType === "pull_request.checks.failed" && failingCount > 0
          ? failingChecks.map((check) => ({
              conclusion: check.conclusion,
              ...(check.htmlUrl ? { htmlUrl: check.htmlUrl } : undefined),
              checkRunId: check.checkRunId,
            }))
          : undefined,
    }),
  );

  const untrustedParts =
    args.eventType === "pull_request.checks.failed"
      ? failingChecks
          .map((check) => {
            const name = oneLineLabel(check.name);
            if (!name) return undefined;
            return check.htmlUrl ? `${name}: ${check.htmlUrl}` : name;
          })
          .filter((part): part is string => part !== undefined)
      : [];
  const untrustedSections = [
    ...(untrustedParts.length > 0
      ? [
          [`Failed checks:`, ...untrustedParts.map((part) => `- ${part}`)].join(
            "\n",
          ),
        ]
      : []),
    ...(checkWarnings.length > 0 ? [checkWarningsText(checkWarnings)] : []),
    ...(incidents.length > 0
      ? [
          [
            "GitHub status incidents:",
            ...incidents.map(
              (incident) =>
                `- ${oneLineLabel(incident.name, 160)} (${incident.status}; ${incident.components.join(", ") || "no components"}; started ${incident.startedAt}${incident.resolvedAt ? `, resolved ${incident.resolvedAt}` : ""}): ${incident.url}`,
            ),
          ].join("\n"),
        ]
      : []),
  ];
  const untrustedText =
    untrustedSections.length > 0 ? untrustedSections.join("\n\n") : undefined;

  const finished = args.finishedCheckSuites;
  const suitesKey =
    args.eventType === CHECKS_COMPLETED
      ? `${finished?.count ?? 0}:${finished?.passing ?? 0}`
      : `${finished?.count ?? 0}`;
  return {
    eventKey:
      args.eventType === CHECKS_WARNED
        ? `github:${args.eventType}:${resource.identifier}:${checkWarningsKey(checkWarnings)}`
        : COMMIT_CHECK_EVENTS.has(args.eventType) && args.headSha
          ? `github:${args.eventType}:${resource.identifier}:${args.headSha.toLowerCase()}:${suitesKey}`
          : gitHubEventKey(
              args.deliveryId,
              pullRequestNumber === undefined
                ? args.eventType
                : `${args.eventType}:${pullRequestNumber}`,
            ),
    eventType: args.eventType,
    occurredAtMs: Date.now(),
    identifier: resource.identifier,
    trustedSummary,
    data,
    ...(untrustedText ? { untrustedText } : undefined),
  };
}

export function selectFailingChecks(
  checkRuns: unknown,
  options?: { checkSuiteId?: number },
): GitHubFailingCheck[] {
  if (!Array.isArray(checkRuns)) return [];
  const failing: GitHubFailingCheck[] = [];
  for (const run of checkRuns) {
    if (!run || typeof run !== "object" || Array.isArray(run)) continue;
    const record = run as Record<string, unknown>;
    if (options?.checkSuiteId !== undefined) {
      const suite = record["check_suite"];
      const suiteId =
        suite &&
        typeof suite === "object" &&
        !Array.isArray(suite) &&
        typeof (suite as { id?: unknown }).id === "number"
          ? (suite as { id: number }).id
          : undefined;
      if (suiteId !== undefined && suiteId !== options.checkSuiteId) continue;
    }
    const conclusion =
      typeof record["conclusion"] === "string"
        ? record["conclusion"]
        : undefined;
    const name =
      typeof record["name"] === "string" ? record["name"].trim() : "";
    const checkRunId =
      typeof record["id"] === "number" && Number.isSafeInteger(record["id"])
        ? record["id"]
        : undefined;
    if (!conclusion || !FAILING_CHECK_CONCLUSIONS.has(conclusion)) continue;
    if (!name || checkRunId === undefined) continue;
    const htmlUrl =
      typeof record["html_url"] === "string" && record["html_url"].length > 0
        ? record["html_url"]
        : undefined;
    failing.push({
      checkRunId,
      conclusion,
      ...(htmlUrl ? { htmlUrl } : undefined),
      name,
    });
  }
  return failing.slice(0, 12);
}

export function normalizeCheckSuiteEvents(
  deliveryId: string,
  body: unknown,
  options?: GitHubCheckSuiteFacts,
): EventInput[] {
  const parsed = checkSuiteWebhookSchema.safeParse(body);
  if (!parsed.success || parsed.data.action !== "completed") return [];
  const conclusion = parsed.data.check_suite.conclusion;
  const eventType = checkSuiteEventType(conclusion);
  const finished = options?.finishedCheckSuites;
  const eventTypes = checkSuiteEventTypes(conclusion).filter((type) => {
    if (type === CHECKS_WARNED) return options?.checkWarnings !== undefined;
    if (type === CHECKS_COMPLETED) return finished !== undefined;
    return (
      type !== CHECKS_PASSED ||
      (finished !== undefined && finished.passing === finished.count)
    );
  });
  if (eventTypes.length === 0 || typeof conclusion !== "string") return [];
  const suite = parsed.data.check_suite;
  const appName =
    suite.app?.name?.trim() || suite.app?.slug?.trim() || undefined;
  const headBranch = checkSuiteHeadBranch(suite.head_branch);
  const headSha =
    typeof suite.head_sha === "string" &&
    /^[0-9a-f]{7,40}$/i.test(suite.head_sha)
      ? suite.head_sha
      : undefined;
  const repository = parsed.data.repository;
  const repo = repository.full_name;
  const shared = {
    appName,
    checkSuiteId: suite.id,
    checkWarnings: options?.checkWarnings,
    deliveryId,
    failingChecks:
      eventType === "pull_request.checks.failed"
        ? options?.failingChecks
        : undefined,
    githubIncidents:
      eventType === "pull_request.checks.failed"
        ? options?.githubIncidents
        : undefined,
    headSha,
    finishedCheckSuites: finished,
    latestCheckRunsCount:
      typeof suite.latest_check_runs_count === "number"
        ? suite.latest_check_runs_count
        : undefined,
    repo,
    suiteConclusion: conclusion,
  } as const;
  const targetPullRequests = checkSuiteTargetPullRequests(parsed.data);
  if (targetPullRequests.length === 0) {
    return eventTypes
      .filter((type) => type !== CHECKS_WARNED)
      .map((type) =>
        buildCheckSuiteEvent({
          ...shared,
          eventType: type,
          ...(headBranch ? { headBranch } : undefined),
        }),
      );
  }
  return eventTypes.flatMap((type) =>
    targetPullRequests.flatMap((pullRequest) => {
      if (pullRequest.stale && type !== "pull_request.checks.failed") {
        return [];
      }
      const facts = options?.pullRequestFactsByNumber?.[pullRequest.number];
      const pullRequestHeadBranch =
        checkSuiteHeadBranch(pullRequest.headRef) ?? headBranch;
      return pullRequestTargets(
        buildCheckSuiteEvent({
          ...shared,
          eventType: type,
          ...(facts?.openerEmail
            ? { openerEmail: facts.openerEmail }
            : undefined),
          ...(facts?.openerUsername
            ? { openerUsername: facts.openerUsername }
            : undefined),
          ...(pullRequestHeadBranch
            ? { headBranch: pullRequestHeadBranch }
            : undefined),
          ...(typeof facts?.isDraft === "boolean"
            ? { isDraft: facts.isDraft }
            : undefined),
          pullRequestNumber: pullRequest.number,
        }),
        repo,
      );
    }),
  );
}

export function checkSuitePullRequests(
  body: unknown,
): Array<{ number: number; repositoryFullName: string }> {
  const parsed = checkSuiteWebhookSchema.safeParse(body);
  if (!parsed.success || parsed.data.action !== "completed") return [];
  const repository = parsed.data.repository;
  return parsed.data.check_suite.pull_requests
    .filter((pullRequest) =>
      isCheckSuiteRepositoryPullRequest(pullRequest, repository.id),
    )
    .map((pullRequest) => ({
      number: pullRequest.number,
      repositoryFullName: repository.full_name,
    }));
}

export function parseCheckSuitePublishTargets(body: unknown):
  | {
      data: { repo: string };
      eventTypes: string[];
      identifiers: string[];
    }
  | undefined {
  const parsed = checkSuiteWebhookSchema.safeParse(body);
  if (!parsed.success || parsed.data.action !== "completed") return undefined;
  const eventTypes = checkSuiteEventTypes(parsed.data.check_suite.conclusion);
  if (eventTypes.length === 0) return undefined;
  const repository = parsed.data.repository;
  const repo = repository.full_name;
  const identifiers = new Set<string>([
    gitHubRepositoryResource({ repo }).identifier,
  ]);
  for (const pullRequest of checkSuiteTargetPullRequests(parsed.data)) {
    if (
      pullRequest.stale &&
      !eventTypes.includes("pull_request.checks.failed")
    ) {
      continue;
    }
    identifiers.add(
      gitHubPullRequestResource({ number: pullRequest.number, repo })
        .identifier,
    );
  }
  return {
    data: { repo: gitHubRepoDataSchema.parse(repo) },
    eventTypes,
    identifiers: [...identifiers],
  };
}

interface CommitCheckMatch {
  body: unknown;
  deliveryId: string;
  hasMatch: EventPublisher["hasMatch"];
  matchKeys: readonly string[];
}

async function mayMatch(
  args: CommitCheckMatch,
  events: EventInput[],
): Promise<boolean> {
  if (!args.hasMatch || events.length === 0) return false;
  if (args.matchKeys.some((key) => LATE_MATCH_KEYS.has(key))) return true;
  return await args.hasMatch(events);
}

function commitCheckCandidates(args: CommitCheckMatch): EventInput[] {
  return normalizeCommitCheckEvents(args.deliveryId, args.body, {
    checkWarnings: [],
    finishedCheckSuites: { count: 1, passing: 1 },
  });
}

export async function wantsCommitCheckSuites(
  args: CommitCheckMatch,
): Promise<boolean> {
  return await mayMatch(args, commitCheckCandidates(args));
}

export async function checkWarningsPullRequest(
  args: CommitCheckMatch,
): Promise<number | undefined> {
  const warned = commitCheckCandidates(args).filter(
    (event) => event.eventType === CHECKS_WARNED,
  );
  const number = warned[0]?.data?.["pullRequest"];
  return typeof number === "number" && (await mayMatch(args, warned))
    ? number
    : undefined;
}

export function normalizeCommitCheckEvents(
  deliveryId: string,
  body: unknown,
  facts: GitHubCheckSuiteFacts & { finishedCheckSuites: FinishedCheckSuites },
): EventInput[] {
  return normalizeCheckSuiteEvents(deliveryId, body, facts).filter((event) =>
    COMMIT_CHECK_EVENTS.has(event.eventType),
  );
}

export function parseCheckSuiteFactsTarget(
  body: unknown,
  options?: { loadPullRequestFacts?: boolean | undefined },
):
  | {
      checkSuiteId: number;
      loadFailingChecks: boolean;
      loadPullRequestFacts: boolean;
      owner: string;
      pullRequestNumbers: number[];
      repoName: string;
      repositoryFullName: string;
    }
  | undefined {
  const parsed = checkSuiteWebhookSchema.safeParse(body);
  if (!parsed.success || parsed.data.action !== "completed") return undefined;
  const conclusion = parsed.data.check_suite.conclusion;
  if (checkSuiteEventTypes(conclusion).length === 0) return undefined;
  const headSha = parsed.data.check_suite.head_sha;
  const checkSuiteId = parsed.data.check_suite.id;
  if (
    typeof headSha !== "string" ||
    !/^[0-9a-f]{7,40}$/i.test(headSha) ||
    typeof checkSuiteId !== "number"
  ) {
    return undefined;
  }
  const repository = parsed.data.repository;
  const pullRequestNumbers = [
    ...new Set(
      checkSuiteTargetPullRequests(parsed.data).map(
        (pullRequest) => pullRequest.number,
      ),
    ),
  ];
  const loadFailingChecks =
    conclusion === "failure" || conclusion === "timed_out";
  const loadPullRequestFacts = Boolean(
    options?.loadPullRequestFacts && pullRequestNumbers.length > 0,
  );
  if (!loadFailingChecks && !loadPullRequestFacts) return undefined;
  return {
    checkSuiteId,
    loadFailingChecks,
    loadPullRequestFacts,
    owner: repository.owner.login,
    pullRequestNumbers,
    repoName: repository.name,
    repositoryFullName: repository.full_name,
  };
}

function checkRunsFromResponse(value: unknown): unknown[] {
  const parsed = checkRunsListResponseSchema.safeParse(value);
  if (!parsed.success) return [];
  return parsed.data.check_runs ?? [];
}

export async function loadCheckSuiteFacts(args: {
  appIdEnv: string;
  body: unknown;
  installationIdEnv: string;
  loadGitHubIncidents?(): Promise<GitHubStatusIncident[]>;
  pullRequestFacts?: "all" | "draft" | undefined;
  cache: PluginCache;
  log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  privateKeyEnv: string;
  responses?: GitHubResponses | undefined;
  tokens?: InstallationTokens | undefined;
}): Promise<GitHubCheckSuiteFacts | undefined> {
  const target = parseCheckSuiteFactsTarget(args.body, {
    loadPullRequestFacts: args.pullRequestFacts !== undefined,
  });
  if (!target) return undefined;

  const facts: GitHubCheckSuiteFacts = {};

  if (target.loadFailingChecks) {
    try {
      const token = await issueInstallationToken({
        appIdEnv: args.appIdEnv,
        installationIdEnv: args.installationIdEnv,
        permissions: { checks: "read" },
        privateKeyEnv: args.privateKeyEnv,
        repositories: [target.repoName],
        tokens: args.tokens,
      });
      const response = await githubRequest(
        "https://api.github.com",
        `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repoName)}/check-suites/${target.checkSuiteId}/check-runs?filter=latest&per_page=100`,
        { token: token.token },
      );
      const failing = selectFailingChecks(checkRunsFromResponse(response), {
        checkSuiteId: target.checkSuiteId,
      });
      if (failing.length > 0) facts.failingChecks = failing;
    } catch (error) {
      logFailOpenFailure(args.log, "GitHub check suite load failed", error, {
        checkSuiteId: target.checkSuiteId,
        repository: `${target.owner}/${target.repoName}`,
      });
    }
  }

  if (target.loadFailingChecks && args.loadGitHubIncidents) {
    try {
      const incidents = await args.loadGitHubIncidents();
      if (incidents.length > 0) facts.githubIncidents = incidents;
    } catch (error) {
      logFailOpenFailure(args.log, "GitHub status load failed", error, {});
    }
  }

  if (target.loadPullRequestFacts && args.pullRequestFacts) {
    const pullRequestFactsByNumber = await loadCheckSuitePullRequestFacts({
      appIdEnv: args.appIdEnv,
      cache: args.cache,
      checkSuiteId: target.checkSuiteId,
      installationIdEnv: args.installationIdEnv,
      log: args.log,
      need: args.pullRequestFacts,
      owner: target.owner,
      privateKeyEnv: args.privateKeyEnv,
      pullRequestNumbers: target.pullRequestNumbers,
      repoName: target.repoName,
      repositoryFullName: target.repositoryFullName,
      responses: args.responses,
      tokens: args.tokens,
    });
    if (Object.keys(pullRequestFactsByNumber).length > 0) {
      facts.pullRequestFactsByNumber = pullRequestFactsByNumber;
    }
  }

  return facts.failingChecks || facts.pullRequestFactsByNumber
    ? facts
    : undefined;
}
