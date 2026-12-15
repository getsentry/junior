import type {
  PluginCache,
  PluginStartedTaskContext,
  PluginStartedTaskDefinition,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  clearGitHubReviewAfterRead,
  GITHUB_PULL_REQUEST_CACHE,
  GITHUB_PULL_REQUEST_PENDING_CACHE,
  type GitHubPullRequestFields,
  isOlderGitHubObject,
  storeGitHubPullRequestFields,
} from "./object-cache.js";
import { gitHubDbSchema } from "./db/database.js";
import { GITHUB_INBOX_SUBJECTS } from "./inbox-subjects.js";
import { gitHubTaskWindow } from "./task-windows.js";
import { checkGitHubConflict } from "./merge-conflict-checks/heartbeat.js";
import {
  markGitHubConflict,
  publishGitHubConflictResolved,
} from "./merge-conflict-checks/resolved.js";
import type {
  GitHubPullRequestRef,
  LoadGitHubPullRequestStacks,
} from "./webhooks/merge-conflict.js";
import {
  aliasedPullRequests,
  githubApprovers,
  githubCheckCounts,
  githubMergeable,
  githubPullRequestFieldsFromNode,
  githubPullRequestReview,
  githubRequestedReviewers,
  pullRequestCardNodeSchema,
  pullRequestHeadFactsNodeSchema,
  type PullRequestRef,
  pullRequestRefFromCacheKey,
} from "./pull-request-graphql.js";

export const GITHUB_PULL_REQUEST_PATCH_TASK = "patchPullRequest";

const payloadSchema = z
  .object({
    key: z.string().min(1),
    sha: z.string().min(1).optional(),
    juniorPushedAtMs: z.number().int().positive().optional(),
  })
  .strict();

interface PatchLoaders {
  loadCards: (refs: PullRequestRef[]) => Promise<unknown>;
  loadConflictHistory: (ref: GitHubPullRequestRef) => Promise<unknown>;
  loadHeadFacts: (refs: PullRequestRef[]) => Promise<unknown>;
  loadStacks: LoadGitHubPullRequestStacks;
}

class GitHubPullRequestPatchPendingError extends Error {
  constructor(key: string, sha: string | undefined) {
    super(
      `GitHub pull request ${key} at ${sha ?? "head"} has no final read yet`,
    );
    this.name = "GitHubPullRequestPatchPendingError";
  }
}

export async function startGitHubPullRequestPatch(args: {
  juniorPushedAtMs?: number;
  key: string;
  nowMs: number;
  sha: string | undefined;
  tasks: PluginTaskStarter;
}): Promise<void> {
  const { juniorPushedAtMs } = args;
  await args.tasks.start({
    ...gitHubTaskWindow(
      `${args.key}:${args.sha ?? ""}${juniorPushedAtMs ? ":push" : ""}`,
      args.nowMs,
    ),
    name: GITHUB_PULL_REQUEST_PATCH_TASK,
    payload: {
      key: args.key,
      ...(args.sha && { sha: args.sha }),
      ...(juniorPushedAtMs && { juniorPushedAtMs }),
    },
  });
}

type HeadFactsNode = z.output<typeof pullRequestHeadFactsNodeSchema>;

async function writeHeadFacts(
  cache: PluginCache,
  key: string,
  node: HeadFactsNode,
  last: boolean,
): Promise<{
  changed: boolean;
  outcome: "again" | "done" | "expire";
  written: boolean;
}> {
  const mergeable = githubMergeable(node.mergeable);
  let outcome: "again" | "done" | "expire" = "done";
  let written = false;
  let changed = false;
  await cache.update<GitHubPullRequestFields | null>(key, (current) => {
    if (!current) return undefined;
    if (current.head?.sha !== node.headRefOid) {
      outcome = "expire";
      return undefined;
    }
    if (isOlderGitHubObject(current, { updated_at: node.updatedAt })) {
      if (current.checks === "pending" || current.mergeable === "pending") {
        outcome = "again";
      }
      return undefined;
    }
    const computing = mergeable === null && current.mergeable === "pending";
    if (computing && !last) outcome = "again";
    written = true;
    const value = {
      ...current,
      approved_by: githubApprovers(node),
      checks: githubCheckCounts(node.commits),
      mergeable: mergeable ?? current.mergeable,
      requested_reviewers: githubRequestedReviewers(node),
      review: githubPullRequestReview(node),
    };
    changed = JSON.stringify(current) !== JSON.stringify(value);
    return {
      ...(computing && last
        ? GITHUB_PULL_REQUEST_PENDING_CACHE
        : GITHUB_PULL_REQUEST_CACHE),
      value,
    };
  });
  return { changed, outcome, written };
}

type PatchContext = PluginStartedTaskContext<z.output<typeof payloadSchema>>;

interface ConflictFields {
  baseBranch: string | undefined;
  url: string | undefined;
}

async function observeMergeState(
  ctx: PatchContext,
  loaders: PatchLoaders,
  ref: PullRequestRef,
  node: Pick<HeadFactsNode, "headRefOid" | "mergeable">,
  fields: ConflictFields,
): Promise<void> {
  const mergeable = githubMergeable(node.mergeable);
  const pullRequest = {
    number: ref.number,
    repositoryFullName: `${ref.owner}/${ref.name}`,
  };
  try {
    if (mergeable === false) {
      await markGitHubConflict(ctx.state, pullRequest);
      if (fields.baseBranch) {
        await checkGitHubConflict(
          {
            codeChanges: ctx.codeChanges,
            db: gitHubDbSchema.parse(ctx.db),
            events: ctx.events,
            inboxItems: ctx.inboxItems,
            loadHistory: loaders.loadConflictHistory,
            loadStacks: loaders.loadStacks,
            log: ctx.log,
            now: new Date(),
          },
          {
            conflict: {
              baseBranch: fields.baseBranch,
              headSha: node.headRefOid,
              ...(fields.url && { url: fields.url }),
            },
            pushedAtMs: ctx.payload.juniorPushedAtMs,
            ref: pullRequest,
          },
        );
      }
    } else if (mergeable === true) {
      await publishGitHubConflictResolved({
        events: ctx.events,
        headSha: node.headRefOid,
        ref: pullRequest,
        state: ctx.state,
      });
    }
  } catch (error) {
    ctx.log.error(
      "GitHub merge conflict mark failed",
      { number: ref.number, repository: pullRequest.repositoryFullName },
      error,
    );
  }
}

async function expirePending(cache: PluginCache, key: string): Promise<void> {
  await cache.update<GitHubPullRequestFields | null>(key, (current) =>
    current?.checks === "pending" || current?.mergeable === "pending"
      ? { ...GITHUB_PULL_REQUEST_PENDING_CACHE, value: current }
      : undefined,
  );
}

async function storeCard(
  ctx: PatchContext,
  ref: PullRequestRef,
  loaders: PatchLoaders,
): Promise<void> {
  const startedAtMs = Date.now();
  const [node] = aliasedPullRequests(
    await loaders.loadCards([ref]),
    1,
    pullRequestCardNodeSchema,
  );
  if (!node) return;
  const { changed, stored } = await storeGitHubPullRequestFields(
    ctx.cache,
    ctx.payload.key,
    githubPullRequestFieldsFromNode(node),
    startedAtMs,
  );
  if (stored && node.state === "OPEN") {
    await observeMergeState(ctx, loaders, ref, node, {
      baseBranch: node.baseRefName,
      url: node.url,
    });
  }
  if (node.databaseId && changed) {
    await ctx.annotations.objectChanged({
      id: String(node.databaseId),
      kind: GITHUB_INBOX_SUBJECTS.pullRequest,
    });
  }
}

export function githubPullRequestPatchTask(
  loaders: PatchLoaders,
): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      const { key, sha } = ctx.payload;
      const ref = pullRequestRefFromCacheKey(key);
      if (!ref)
        throw new Error(`GitHub patch key ${key} names no pull request`);
      const cached = await ctx.cache.get<GitHubPullRequestFields | null>(key, {
        stale: true,
      });
      if (cached === undefined) {
        await storeCard(ctx, ref, loaders);
        return;
      }
      if (cached && sha && cached.head?.sha !== sha) return;
      const startedAtMs = Date.now();
      let node: HeadFactsNode | undefined;
      try {
        [node] = aliasedPullRequests(
          await loaders.loadHeadFacts([ref]),
          1,
          pullRequestHeadFactsNodeSchema,
        );
      } catch (error) {
        if (ctx.lastDelivery) await expirePending(ctx.cache, key);
        throw error;
      }
      const write = node
        ? await writeHeadFacts(ctx.cache, key, node, ctx.lastDelivery)
        : undefined;
      if (node && write?.written) {
        await clearGitHubReviewAfterRead(ctx.cache, key, {
          review: githubPullRequestReview(node),
          startedAtMs,
        });
        await observeMergeState(ctx, loaders, ref, node, {
          baseBranch: cached?.base?.ref,
          url: cached?.html_url,
        });
      }
      if (node?.databaseId && write?.changed) {
        await ctx.annotations.objectChanged({
          id: String(node.databaseId),
          kind: GITHUB_INBOX_SUBJECTS.pullRequest,
        });
      }
      const outcome = write?.outcome ?? "expire";
      if (outcome === "again" && !ctx.lastDelivery) {
        throw new GitHubPullRequestPatchPendingError(key, sha);
      }
      if (outcome !== "done") await expirePending(ctx.cache, key);
    },
  };
}
