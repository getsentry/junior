/**
 * Patches that read the merge state, check counts, and review state of a
 * pull request soon after a push, check, or review event, and write only
 * those fields into its cache entry, or its whole card when it has none.
 *
 * GitHub computes mergeability shortly after a push, so a webhook often
 * says `mergeable: null`, and check events carry no counts. The entry then
 * shows both as `pending` until a patch reads them. A patch is a plugin
 * task that runs 5 s after the 5 s window of its event (`task-windows.ts`),
 * so the wait survives the end of the webhook request. Events for one head
 * commit in one window share one task. A patch names its pull request by
 * the repository and number of its cache key, and reads like the cards of
 * a page (`pull-request-prefetch.ts`).
 */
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
    /** Cache entry `pulls:owner/repo#N`. */
    key: z.string().min(1),
    /**
     * Head commit of the event. A conflict check of a pull request with no
     * entry and no head commit in its webhook has none, and stores the card.
     */
    sha: z.string().min(1).optional(),
    /** When Junior pushed `sha`, for the patch of its own push. */
    juniorPushedAtMs: z.number().int().positive().optional(),
  })
  .strict();

/** GitHub reads of a patch. */
interface PatchLoaders {
  loadCards: (refs: PullRequestRef[]) => Promise<unknown>;
  /** Read `PULL_REQUEST_CONFLICT_HISTORY` for the conflict policy. */
  loadConflictHistory: (ref: GitHubPullRequestRef) => Promise<unknown>;
  loadHeadFacts: (refs: PullRequestRef[]) => Promise<unknown>;
  loadStacks: LoadGitHubPullRequestStacks;
}

/**
 * The patch read is not final yet: GitHub still computes the merge state,
 * or a webhook came after the read. The queue delivers the task again.
 */
class GitHubPullRequestPatchPendingError extends Error {
  constructor(key: string, sha: string | undefined) {
    super(
      `GitHub pull request ${key} at ${sha ?? "head"} has no final read yet`,
    );
    this.name = "GitHubPullRequestPatchPendingError";
  }
}

/**
 * Start the patch of the pull request in cache entry `key`. A second event
 * for the same head commit in the same window does nothing, so a burst
 * makes one query. A later event starts a new patch with its own retries,
 * because each event can start a new computation.
 */
export async function startGitHubPullRequestPatch(args: {
  juniorPushedAtMs?: number;
  key: string;
  nowMs: number;
  sha: string | undefined;
  tasks: PluginTaskStarter;
}): Promise<void> {
  const { juniorPushedAtMs } = args;
  await args.tasks.start({
    // Another event's patch must not take the place of Junior's push.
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

// Write the read fields, only over an entry of the same head commit that
// is not newer than the read. Return `again` to read again: GitHub still
// computes the merge state, or a webhook came after the read and its
// fields still wait. Return `expire` when the read is of another head
// commit than the entry, as for a dropped patch. On the last delivery, a
// merge state that GitHub still computes stays pending only briefly, so
// the next read asks GitHub. `written` says whether the read was current.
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
      // A check event leaves a known merge state as it is.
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

/** The pull request fields of a conflict that the head facts do not read. */
interface ConflictFields {
  baseBranch: string | undefined;
  draft: boolean | undefined;
  url: string | undefined;
}

// A patch reads the merge state that a push or a new base changes, so it
// also marks a conflict and publishes its fix
// (`merge-conflict-checks/resolved.ts`), and a conflict that a Watch wants
// goes through the conflict policy. A failure is logged, and the mark waits
// for the next read.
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
            draft: fields.draft === true,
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

// A dropped patch leaves its pending fields fresh only briefly, so the
// next read loads the entry from GitHub. The stale copy stays for errors.
async function expirePending(cache: PluginCache, key: string): Promise<void> {
  await cache.update<GitHubPullRequestFields | null>(key, (current) =>
    current?.checks === "pending" || current?.mergeable === "pending"
      ? { ...GITHUB_PULL_REQUEST_PENDING_CACHE, value: current }
      : undefined,
  );
}

// The entry is gone, such as after its TTL, so the patch stores the whole
// card. A failure throws, and the queue delivers the task again.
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
  // A newer entry rejects a stale read, whose merge state must not mark.
  if (stored && node.state === "OPEN") {
    await observeMergeState(ctx, loaders, ref, node, {
      baseBranch: node.baseRefName,
      draft: node.isDraft,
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

/**
 * Read the merge state, checks, and review state of one pull request into
 * its entry, or its whole card when it has none. While the read is not
 * final, the task throws, and the queue delivers it again with backoff. On
 * the last delivery, a merge state that GitHub still computes stays pending
 * only briefly, so the next read asks GitHub. A pull request missing from
 * the answer, of another head commit, or whose query fails on the last
 * delivery, leaves its pending fields fresh only briefly too.
 */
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
      // A push since this task started has its own task, which owns the
      // entry now.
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
      // A read that the entry rejects is stale: a newer push or webhook
      // came after it, so its merge state must not mark or publish.
      if (node && write?.written) {
        // A review webhook during the read makes its decision stale.
        await clearGitHubReviewAfterRead(ctx.cache, key, {
          review: githubPullRequestReview(node),
          startedAtMs,
        });
        await observeMergeState(ctx, loaders, ref, node, {
          baseBranch: cached?.base?.ref,
          draft: cached?.draft,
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
