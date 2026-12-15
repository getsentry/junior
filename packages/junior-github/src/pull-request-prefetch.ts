import type { ObjectLinkContext } from "@sentry/junior-plugin-api";
import pLimit, { type LimitFunction } from "p-limit";
import { pullRequestCards } from "./graphql-documents.js";
import {
  githubObjectCacheKey,
  githubPullRequestFieldsSchema,
  storeGitHubPullRequestFields,
} from "./object-cache.js";
import {
  aliasedPullRequests,
  githubPullRequestFieldsFromNode,
  pullRequestCardNodeSchema,
  pullRequestChunks,
  type PullRequestRef,
  pullRequestVariables,
} from "./pull-request-graphql.js";
import { viewerCanSeeRepository } from "./repository-access.js";
import { githubApi } from "./tool-support/github-api.js";

const PREFETCH_CONCURRENCY = 10;

const QUERY_TIMEOUT_MS = 10_000;

const PAGE_BUDGET_MS = 20_000;

function cacheKey(ref: PullRequestRef): string {
  return githubObjectCacheKey("pulls", `${ref.owner}/${ref.name}`, ref.number);
}

function needsReview(entry: unknown): boolean {
  const fields = githubPullRequestFieldsSchema.safeParse(entry);
  return (
    fields.success &&
    (fields.data.approved_by === undefined ||
      (fields.data.state === "open" && fields.data.review === undefined))
  );
}

async function missingRefs(
  ctx: ObjectLinkContext,
  refs: PullRequestRef[],
): Promise<PullRequestRef[]> {
  const missing = await pLimit(PREFETCH_CONCURRENCY).map(refs, async (ref) => {
    const entry = await ctx.cache.get(cacheKey(ref));
    if (entry !== undefined && !needsReview(entry)) return false;
    return await viewerCanSeeRepository(ctx, ref);
  });
  return refs.filter((_, index) => missing[index]);
}

async function loadChunk(
  ctx: ObjectLinkContext,
  refs: PullRequestRef[],
  deadlineMs: number,
): Promise<void> {
  const startedAtMs = Date.now();
  const leftMs = deadlineMs - startedAtMs;
  if (leftMs <= 0) throw new Error("The page has no time left for cards");
  const response = await githubApi(ctx.egress, {
    body: {
      ...pullRequestCards(refs.length),
      variables: pullRequestVariables(refs),
    },
    method: "POST",
    operation: "github.pull.get",
    path: "/graphql",
    signal: AbortSignal.timeout(Math.min(QUERY_TIMEOUT_MS, leftMs)),
  });
  if (!response.ok) {
    throw new Error(
      `GitHub pull request cards lookup failed with HTTP ${response.status}`,
    );
  }
  const nodes = aliasedPullRequests(
    response.body,
    refs.length,
    pullRequestCardNodeSchema,
  );
  await pLimit(PREFETCH_CONCURRENCY).map(refs, async (ref, index) => {
    const node = nodes[index];
    if (node) {
      await storeGitHubPullRequestFields(
        ctx.cache,
        cacheKey(ref),
        githubPullRequestFieldsFromNode(node),
        startedAtMs,
      );
    }
  });
}

async function loadInHalves<T>(args: {
  canSplit(): boolean;
  failed(items: T[], error: unknown): Promise<void>;
  items: T[];
  load(items: T[]): Promise<void>;
}): Promise<void> {
  try {
    await args.load(args.items);
  } catch (error) {
    if (args.items.length === 1 || !args.canSplit()) {
      await args.failed(args.items, error);
      return;
    }
    const half = Math.ceil(args.items.length / 2);
    await Promise.all(
      [args.items.slice(0, half), args.items.slice(half)].map((items) =>
        loadInHalves({ ...args, items }),
      ),
    );
  }
}

async function loadRefs(
  ctx: ObjectLinkContext,
  limit: LimitFunction,
  refs: PullRequestRef[],
  deadlineMs: number,
  outOfTime: PullRequestRef[],
): Promise<void> {
  await loadInHalves({
    canSplit: () => Date.now() < deadlineMs,
    failed: async (failed, error) => {
      if (Date.now() >= deadlineMs) {
        outOfTime.push(...failed);
        return;
      }
      const [only] = failed;
      if (only) {
        ctx.log.error(
          "GitHub pull request card query failed",
          { number: only.number, repository: `${only.owner}/${only.name}` },
          error,
        );
      }
    },
    items: refs,
    load: async (part) => await limit(() => loadChunk(ctx, part, deadlineMs)),
  });
}

export async function prefetchGitHubPullRequests(
  ctx: ObjectLinkContext,
  refs: PullRequestRef[],
): Promise<PullRequestRef[]> {
  const deadlineMs = Date.now() + PAGE_BUDGET_MS;
  const chunks = pullRequestChunks(await missingRefs(ctx, refs));
  const queries = pLimit(PREFETCH_CONCURRENCY);
  const outOfTime: PullRequestRef[] = [];
  await pLimit(PREFETCH_CONCURRENCY).map(chunks, (chunk) =>
    loadRefs(ctx, queries, chunk, deadlineMs, outOfTime),
  );
  return outOfTime;
}
