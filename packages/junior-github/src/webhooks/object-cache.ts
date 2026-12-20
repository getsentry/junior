import type {
  ObjectSubject,
  PluginCache,
  PluginState,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  GITHUB_ISSUE_CACHE,
  GITHUB_PULL_REQUEST_CACHE,
  githubIssueFieldsSchema,
  githubObjectCacheKey,
  githubPullRequestFieldsSchema,
  type GitHubPullRequestFields,
  mergeGitHubObject,
  markGitHubReviewCleared,
  mergeGitHubPullRequest,
  withoutGitHubReview,
} from "../object-cache.js";
import { GITHUB_INBOX_SUBJECTS } from "../inbox-subjects.js";
import { markGitHubConflict } from "../merge-conflict-checks/resolved.js";
import { startGitHubPullRequestPatch } from "../pull-request-patches.js";
import { isBotLogin } from "./ownership.js";

const repositorySchema = z.object({ full_name: z.string().min(1) });
const issueEventSchema = z.object({
  action: z.string().optional(),
  issue: githubIssueFieldsSchema,
  repository: repositorySchema,
});
const pullRequestEventSchema = z.object({
  action: z.string().optional(),
  pull_request: githubPullRequestFieldsSchema,
  repository: repositorySchema,
  sender: z.object({ login: z.string() }).optional(),
});
const pullRequestReviewEventSchema = z.object({
  action: z.string().optional(),
  pull_request: z.object({
    head: z.object({ sha: z.string().min(1) }).optional(),
    number: z.number().int().positive(),
  }),
  repository: repositorySchema,
});

const REVIEW_ACTIONS = {
  pull_request: new Set(["review_requested", "review_request_removed"]),
  pull_request_review: new Set(["dismissed", "submitted"]),
};

const checkPullRequestsSchema = z.array(
  z.object({
    id: z.number().int().positive().optional(),
    number: z.number().int().positive(),
  }),
);
const checkSuiteEventSchema = z.object({
  check_suite: z.object({
    head_sha: z.string().min(1),
    pull_requests: checkPullRequestsSchema,
  }),
  repository: repositorySchema,
});
const checkRunEventSchema = z.object({
  check_run: z.object({
    head_sha: z.string().min(1),
    pull_requests: checkPullRequestsSchema,
  }),
  repository: repositorySchema,
});

const GONE_TTL_MS = 3 * 24 * 60 * 60_000;

function goneKey(key: string): string {
  return `gone:${key}`;
}

const objectIdSchema = z.object({ id: z.number().int().positive() });

function webhookSubject(
  body: unknown,
  field: "issue" | "pull_request",
): ObjectSubject | undefined {
  const parsed = z.object({ [field]: objectIdSchema }).safeParse(body);
  if (!parsed.success) return undefined;
  return {
    id: String(parsed.data[field]!.id),
    kind:
      field === "issue"
        ? GITHUB_INBOX_SUBJECTS.issue
        : GITHUB_INBOX_SUBJECTS.pullRequest,
  };
}

function sameValue(current: unknown, next: unknown): boolean {
  return JSON.stringify(current ?? null) === JSON.stringify(next ?? null);
}

interface RefreshArgs {
  body: unknown;
  botEmail?: string | undefined;
  cache: PluginCache;
  objectChanged(subject: ObjectSubject): Promise<void>;
  nowMs: number;
  state: PluginState;
  tasks: PluginTaskStarter;
}

async function refreshPullRequest(
  args: RefreshArgs,
  event: z.output<typeof pullRequestEventSchema>,
): Promise<void> {
  const { action = "", pull_request: payload, repository, sender } = event;
  const reviewChanged = REVIEW_ACTIONS.pull_request.has(action);
  const key = githubObjectCacheKey(
    "pulls",
    repository.full_name,
    payload.number,
  );
  let patch = false;
  let conflicted = false;
  let changed = false;
  if (reviewChanged) await markGitHubReviewCleared(args.cache, key);
  const fields =
    action === "enqueued" || action === "dequeued"
      ? { ...payload, in_merge_queue: action === "enqueued" }
      : payload;
  await args.cache.update<GitHubPullRequestFields | null>(key, (current) => {
    const merged = mergeGitHubPullRequest(current, fields);
    patch = merged?.patch ?? false;
    conflicted =
      merged?.fields.state === "open" &&
      (payload.mergeable === false || (patch && current?.mergeable === false));
    const value = merged
      ? {
          ...GITHUB_PULL_REQUEST_CACHE,
          value: reviewChanged
            ? withoutGitHubReview(merged.fields)
            : merged.fields,
        }
      : reviewChanged && current?.review !== undefined
        ? { ...GITHUB_PULL_REQUEST_CACHE, value: withoutGitHubReview(current) }
        : undefined;
    changed = Boolean(value) && !sameValue(current, value?.value);
    return value;
  });
  const subject = webhookSubject(args.body, "pull_request");
  if (changed && subject) await args.objectChanged(subject);
  if (conflicted) {
    await markGitHubConflict(args.state, {
      number: payload.number,
      repositoryFullName: repository.full_name,
    });
  }
  const sha = payload.head?.sha;
  if (sha && (patch || reviewChanged)) {
    const juniorPush =
      action === "synchronize" && isBotLogin(sender?.login, args.botEmail);
    await startGitHubPullRequestPatch({
      ...(juniorPush ? { juniorPushedAtMs: args.nowMs } : undefined),
      key,
      nowMs: args.nowMs,
      sha,
      tasks: args.tasks,
    });
  }
}

async function refreshChecks(
  args: RefreshArgs,
  pulls: Array<{ key: string; subject?: ObjectSubject }>,
  sha: string,
): Promise<void> {
  for (const { key, subject } of pulls) {
    let patch = false;
    let changed = false;
    // oxlint-disable-next-line no-await-in-loop -- A check event names one or a few pull requests.
    await args.cache.update<GitHubPullRequestFields | null>(key, (current) => {
      if (current === undefined) {
        patch = true;
        return undefined;
      }
      if (current?.state !== "open" || current.head?.sha !== sha)
        return undefined;
      patch = true;
      changed = current.checks !== "pending";
      return {
        ...GITHUB_PULL_REQUEST_CACHE,
        value: { ...current, checks: "pending" },
      };
    });
    if (changed && subject) {
      // oxlint-disable-next-line no-await-in-loop -- A check event names one or a few pull requests.
      await args.objectChanged(subject);
    }
    if (patch) {
      // oxlint-disable-next-line no-await-in-loop -- A check event names one or a few pull requests.
      await startGitHubPullRequestPatch({
        key,
        nowMs: args.nowMs,
        sha,
        tasks: args.tasks,
      });
    }
  }
}

function checkEventTarget(
  body: unknown,
  eventName: string,
):
  | { pulls: Array<{ key: string; subject?: ObjectSubject }>; sha: string }
  | undefined {
  const event =
    eventName === "check_suite"
      ? checkSuiteEventSchema.safeParse(body)
      : eventName === "check_run"
        ? checkRunEventSchema.safeParse(body)
        : undefined;
  if (!event?.success) return undefined;
  const { repository } = event.data;
  const check =
    "check_suite" in event.data ? event.data.check_suite : event.data.check_run;
  return {
    pulls: check.pull_requests.map((pull) => ({
      key: githubObjectCacheKey("pulls", repository.full_name, pull.number),
      ...(pull.id && {
        subject: {
          id: String(pull.id),
          kind: GITHUB_INBOX_SUBJECTS.pullRequest,
        },
      }),
    })),
    sha: check.head_sha,
  };
}

export async function refreshGitHubObjectCache(
  args: RefreshArgs & { eventName: string },
): Promise<void> {
  if (args.eventName === "pull_request") {
    const event = pullRequestEventSchema.safeParse(args.body);
    if (event.success) await refreshPullRequest(args, event.data);
    return;
  }
  if (args.eventName === "pull_request_review") {
    const event = pullRequestReviewEventSchema.safeParse(args.body);
    if (!event.success) return;
    if (!REVIEW_ACTIONS.pull_request_review.has(event.data.action ?? "")) {
      return;
    }
    const key = githubObjectCacheKey(
      "pulls",
      event.data.repository.full_name,
      event.data.pull_request.number,
    );
    await markGitHubReviewCleared(args.cache, key);
    let changed = false;
    let sha = event.data.pull_request.head?.sha;
    await args.cache.update<GitHubPullRequestFields | null>(key, (current) => {
      sha ??= current?.head?.sha;
      if (current?.review === undefined) return undefined;
      changed = true;
      return {
        ...GITHUB_PULL_REQUEST_CACHE,
        value: withoutGitHubReview(current),
      };
    });
    const subject = webhookSubject(args.body, "pull_request");
    if (changed && subject) await args.objectChanged(subject);
    if (sha) {
      await startGitHubPullRequestPatch({
        key,
        nowMs: args.nowMs,
        sha,
        tasks: args.tasks,
      });
    }
    return;
  }
  if (args.eventName === "issues") {
    const event = issueEventSchema.safeParse(args.body);
    if (!event.success) return;
    const { action, issue, repository } = event.data;
    const key = githubObjectCacheKey(
      "issues",
      repository.full_name,
      issue.number,
    );
    const subject = webhookSubject(args.body, "issue");
    if (action === "transferred") {
      await args.cache.delete(key);
      if (subject) await args.objectChanged(subject);
      return;
    }
    if (action === "deleted") {
      await args.state.set(goneKey(key), true, GONE_TTL_MS);
      await args.cache.update(key, () => ({ ttlMs: GONE_TTL_MS, value: null }));
      if (subject) await args.objectChanged(subject);
      return;
    }
    if (await args.state.get(goneKey(key))) return;
    let changed = false;
    await args.cache.update<typeof issue | null>(key, (current) => {
      const value = mergeGitHubObject(current, issue);
      changed = Boolean(value) && !sameValue(current, value);
      return value && { ...GITHUB_ISSUE_CACHE, value };
    });
    if (changed && subject) await args.objectChanged(subject);
    return;
  }
  const target = checkEventTarget(args.body, args.eventName);
  if (target) await refreshChecks(args, target.pulls, target.sha);
}
