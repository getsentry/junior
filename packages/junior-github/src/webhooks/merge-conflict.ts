import type {
  EventInput,
  EventPublisher,
  PluginCache,
  PluginCodeChanges,
  PluginThreadInboxItems,
  PluginLogger,
  PluginState,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import { GitHubRequestError } from "../credential-support.js";
import type { GitHubDb } from "../db/database.js";
import { gitHubPullRequestResource } from "../events/pull-request.js";
import { gitHubRepoDataSchema } from "../events/scope.js";
import {
  type GitHubPullRequestFields,
  githubObjectCacheKey,
  writeGitHubCachedMergeable,
} from "../object-cache.js";
import { startGitHubPullRequestPatch } from "../pull-request-patches.js";
import { applyGitHubConflictPolicy } from "../merge-conflict-checks/policy.js";
import {
  gitHubConflictResolvedEvents,
  markGitHubConflict,
  publishGitHubConflictResolved,
} from "../merge-conflict-checks/resolved.js";
import { stackSchema } from "../tool-support/stack-pull-request.js";
import { pullRequestTargets } from "./event-targets.js";
import { logFailOpenFailure } from "./fail-open-log.js";

const PULL_REQUEST_CHECK_CONCURRENCY = 5;

const EVENT_TYPE = "pull_request.merge_conflict";

const UNCHECKED_EVENT_TYPES = new Set([
  "pull_request.closed_unmerged",
  "pull_request.merged",
  "pull_request.synchronized",
]);

export const gitHubPullRequestMergeSchema = z.object({
  base: z.object({ ref: z.string().min(1) }),
  number: z.number().int().positive().optional(),
  head: z.object({ sha: z.string().min(1) }),
  html_url: z.string().min(1).optional(),
  mergeable: z.boolean().nullable().optional(),
  mergeable_state: z.string().optional(),
  state: z.string(),
});

export interface GitHubMergeConflict {
  baseBranch: string;
  headSha: string;
  url?: string;
}

export interface GitHubPullRequestRef {
  number: number;
  repositoryFullName: string;
}

export function gitHubMergeConflictEvents(
  input: GitHubPullRequestRef & { conflict?: GitHubMergeConflict },
): EventInput[] {
  const { conflict } = input;
  const repo = gitHubRepoDataSchema.parse(input.repositoryFullName);
  const resource = gitHubPullRequestResource({ number: input.number, repo });
  return pullRequestTargets(
    {
      eventKey: `github:merge-conflict:${resource.identifier}${conflict ? `:${conflict.headSha}` : ""}`,
      eventType: EVENT_TYPE,
      identifier: resource.identifier,
      objectType: "code_change",
      occurredAtMs: Date.now(),
      trustedSummary: `${resource.label} has merge conflicts${conflict ? ` with ${conflict.baseBranch}` : ""}.`,
      data: { repo, pullRequest: input.number, ...conflict },
    },
    repo,
  );
}

export type LoadGitHubPullRequestStacks = (
  ref: GitHubPullRequestRef,
) => Promise<unknown>;

export async function withGitHubConflictStack(
  events: EventInput[],
  args: {
    loadStacks?: LoadGitHubPullRequestStacks | undefined;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
    ref: GitHubPullRequestRef;
  },
): Promise<EventInput[]> {
  if (events.length === 0 || !args.loadStacks) return events;
  let stack: number | false;
  try {
    const [found] = z.array(stackSchema).parse(await args.loadStacks(args.ref));
    stack = found?.number ?? false;
  } catch (error) {
    if (!(error instanceof GitHubRequestError && error.status === 404)) {
      logFailOpenFailure(
        args.log,
        "GitHub pull request stack read failed",
        error,
        {
          pullRequest: args.ref.number,
          repository: args.ref.repositoryFullName,
        },
      );
      return events;
    }
    stack = false;
  }
  return events.map((event) => ({
    ...event,
    data: { ...event.data, stack },
  }));
}

function pullRequestRefs(events: EventInput[]): GitHubPullRequestRef[] {
  const refs = new Map<string, GitHubPullRequestRef>();
  for (const event of events) {
    const { pullRequest, repo } = event.data ?? {};
    if (
      !event.eventType.startsWith("pull_request.") ||
      UNCHECKED_EVENT_TYPES.has(event.eventType) ||
      typeof pullRequest !== "number" ||
      typeof repo !== "string"
    ) {
      continue;
    }
    refs.set(`${repo}#${pullRequest}`, {
      number: pullRequest,
      repositoryFullName: repo,
    });
  }
  return [...refs.values()];
}

function deliveredPullRequest(
  payload: unknown,
  ref: GitHubPullRequestRef,
): z.infer<typeof gitHubPullRequestMergeSchema> | undefined {
  const parsed = z
    .object({ pull_request: gitHubPullRequestMergeSchema })
    .safeParse(payload);
  const pullRequest = parsed.success ? parsed.data.pull_request : undefined;
  return pullRequest?.number === ref.number &&
    typeof pullRequest.mergeable === "boolean"
    ? pullRequest
    : undefined;
}

async function startMergeStatePatch(
  args: { cache: PluginCache; tasks: PluginTaskStarter },
  ref: GitHubPullRequestRef,
): Promise<void> {
  const key = githubObjectCacheKey("pulls", ref.repositoryFullName, ref.number);
  const cached = await args.cache.get<GitHubPullRequestFields | null>(key, {
    stale: true,
  });
  if (cached === null || (cached && cached.state !== "open")) return;
  await startGitHubPullRequestPatch({
    key,
    nowMs: Date.now(),
    sha: cached?.head?.sha,
    tasks: args.tasks,
  });
}

export async function loadGitHubMergeConflictEvents(args: {
  cache: PluginCache;
  codeChanges: Pick<PluginCodeChanges, "list">;
  db: GitHubDb;
  deliveryId: string;
  events: EventInput[];
  hasMatch: EventPublisher["hasMatch"];
  loadConflictHistory?:
    | ((ref: GitHubPullRequestRef) => Promise<unknown>)
    | undefined;
  loadStacks?: LoadGitHubPullRequestStacks | undefined;
  log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  pullRequestPayload?: unknown;
  inboxItems: PluginThreadInboxItems;
  publisher: Pick<EventPublisher, "publish">;
  state: PluginState;
  tasks: PluginTaskStarter;
}): Promise<EventInput[]> {
  const { hasMatch, loadConflictHistory } = args;
  if (!hasMatch || !loadConflictHistory) return [];
  const check = async (ref: GitHubPullRequestRef): Promise<EventInput[]> => {
    const [wantsConflict, wantsFix] = await Promise.all([
      hasMatch(gitHubMergeConflictEvents(ref)),
      hasMatch(gitHubConflictResolvedEvents(ref, "")),
    ]);
    if (!wantsConflict && !wantsFix) return [];
    try {
      const loaded = deliveredPullRequest(args.pullRequestPayload, ref);
      if (!loaded) {
        await startMergeStatePatch(args, ref);
        return [];
      }
      if (loaded.state !== "open") return [];
      if (loaded.mergeable === true) {
        await writeGitHubCachedMergeable(args.cache, ref, {
          headSha: loaded.head.sha,
          mergeable: true,
        });
        await publishGitHubConflictResolved({
          events: args.publisher,
          headSha: loaded.head.sha,
          ref,
          state: args.state,
        });
        return [];
      }
      if (loaded.mergeable !== false || loaded.mergeable_state !== "dirty") {
        return [];
      }
      await markGitHubConflict(args.state, ref);
      if (!wantsConflict) return [];
      const conflict: GitHubMergeConflict = {
        baseBranch: loaded.base.ref,
        headSha: loaded.head.sha,
        ...(loaded.html_url ? { url: loaded.html_url } : undefined),
      };
      const events = await applyGitHubConflictPolicy({
        codeChanges: args.codeChanges,
        conflict,
        db: args.db,
        events: gitHubMergeConflictEvents({ ...ref, conflict }),
        loadHistory: loadConflictHistory,
        log: args.log,
        now: new Date(),
        ref,
        inboxItems: args.inboxItems,
      });
      return await withGitHubConflictStack(events, {
        loadStacks: args.loadStacks,
        log: args.log,
        ref,
      });
    } catch (error) {
      logFailOpenFailure(
        args.log,
        "GitHub pull request merge conflict check failed",
        error,
        {
          deliveryId: args.deliveryId,
          pullRequest: ref.number,
          repository: ref.repositoryFullName,
        },
      );
      return [];
    }
  };
  const conflicts = await pLimit(PULL_REQUEST_CHECK_CONCURRENCY).map(
    pullRequestRefs(args.events),
    (ref) => check(ref),
  );
  return conflicts.flat();
}
