import type { PluginCache } from "@sentry/junior-plugin-api";
import * as z from "zod";

const ISSUE_CACHE_TTL_MS = 60_000;

const GITHUB_PULL_REQUEST_CACHE_TTL_MS = 60 * 60_000;

export const GITHUB_ISSUE_CACHE = {
  staleIfError: true,
  ttlMs: ISSUE_CACHE_TTL_MS,
} as const;

export const GITHUB_PULL_REQUEST_CACHE = {
  staleIfError: true,
  ttlMs: GITHUB_PULL_REQUEST_CACHE_TTL_MS,
} as const;

const GITHUB_PULL_REQUEST_PENDING_TTL_MS = 15_000;

export const GITHUB_PULL_REQUEST_PENDING_CACHE = {
  staleIfError: true,
  ttlMs: GITHUB_PULL_REQUEST_PENDING_TTL_MS,
} as const;

export function githubObjectCacheOptions(collection: "issues" | "pulls") {
  return collection === "pulls"
    ? GITHUB_PULL_REQUEST_CACHE
    : GITHUB_ISSUE_CACHE;
}

const person = z.object({ login: z.string() });
const label = z.union([z.string(), z.object({ name: z.string() })]);
const objectFields = {
  body: z.string().nullable().optional(),
  html_url: z.string(),
  id: z.number().int().positive().optional(),
  number: z.number().int().positive(),
  state: z.string(),
  title: z.string(),
  updated_at: z.string().optional(),
  user: person.nullable().optional(),
};

export const githubIssueFieldsSchema = z.object({
  ...objectFields,
  assignees: z.array(person).optional(),
  labels: z.array(label).optional(),
  pull_request: z.object({}).optional(),
});

const count = z.number().int().nonnegative();

const githubCheckCountsSchema = z.object({
  failed: count,
  passed: count,
  pending: count,
});

export const githubPullRequestFieldsSchema = z.object({
  ...objectFields,
  additions: count.optional(),
  approved_by: z.array(person).optional(),
  assignees: z.array(person).optional(),
  base: z.object({ ref: z.string() }).optional(),
  changed_files: count.optional(),
  checks: z.union([githubCheckCountsSchema, z.literal("pending")]).optional(),
  deletions: count.optional(),
  draft: z.boolean().optional(),
  in_merge_queue: z.boolean().optional(),
  head: z.object({ ref: z.string(), sha: z.string().optional() }).optional(),
  mergeable: z
    .union([z.boolean(), z.literal("pending")])
    .nullable()
    .optional(),
  merged: z.boolean().optional(),
  requested_reviewers: z.array(person).optional(),
  review: z
    .enum(["approved", "changes_requested", "required"])
    .nullable()
    .optional(),
});

export type GitHubIssueFields = z.infer<typeof githubIssueFieldsSchema>;
export type GitHubPullRequestFields = z.infer<
  typeof githubPullRequestFieldsSchema
>;

export function withoutGitHubReview(
  fields: GitHubPullRequestFields,
): GitHubPullRequestFields {
  const { review: _, ...rest } = fields;
  return rest;
}

const REVIEW_CLEARED_TTL_MS = 60_000;

function reviewClearedKey(key: string): string {
  return `review-cleared:${key}`;
}

export async function markGitHubReviewCleared(
  cache: PluginCache,
  key: string,
): Promise<void> {
  await cache.update<number>(reviewClearedKey(key), () => ({
    ttlMs: REVIEW_CLEARED_TTL_MS,
    value: Date.now(),
  }));
}

export async function clearGitHubReviewAfterRead(
  cache: PluginCache,
  key: string,
  read: { review: GitHubPullRequestFields["review"]; startedAtMs: number },
): Promise<void> {
  if (read.review === undefined) return;
  const clearedAt = await cache.get<number>(reviewClearedKey(key));
  if (clearedAt === undefined || clearedAt < read.startedAtMs) return;
  await cache.update<GitHubPullRequestFields | null>(key, (current) =>
    !current || current.review !== read.review
      ? undefined
      : { ...GITHUB_PULL_REQUEST_CACHE, value: withoutGitHubReview(current) },
  );
}

export function githubPullRequestEntry(fields: GitHubPullRequestFields) {
  return fields.state === "open" && fields.mergeable === null
    ? {
        ...GITHUB_PULL_REQUEST_PENDING_CACHE,
        value: { ...fields, mergeable: "pending" as const },
      }
    : { ...GITHUB_PULL_REQUEST_CACHE, value: fields };
}

export function withCachedMergeQueue(
  fields: GitHubPullRequestFields,
  cached: unknown,
): GitHubPullRequestFields {
  if (fields.state !== "open" || fields.in_merge_queue !== undefined) {
    return fields;
  }
  const previous = githubPullRequestFieldsSchema.safeParse(cached).data;
  return previous?.in_merge_queue !== undefined &&
    previous.state === "open" &&
    previous.head?.sha === fields.head?.sha
    ? { ...fields, in_merge_queue: previous.in_merge_queue }
    : fields;
}

export function githubObjectCacheKey(
  collection: "issues" | "pulls",
  repo: string,
  number: number | string,
): string {
  return `${collection}:${repo}#${number}`.toLowerCase();
}

export async function writeGitHubCachedMergeable(
  cache: PluginCache,
  ref: { number: number; repositoryFullName: string },
  read: { headSha: string; mergeable: boolean },
): Promise<void> {
  await cache.update<GitHubPullRequestFields | null>(
    githubObjectCacheKey("pulls", ref.repositoryFullName, ref.number),
    (current) =>
      current?.mergeable === !read.mergeable &&
      current.head?.sha === read.headSha
        ? {
            ...GITHUB_PULL_REQUEST_CACHE,
            value: { ...current, mergeable: read.mergeable },
          }
        : undefined,
  );
}

export async function storeGitHubPullRequestFields(
  cache: PluginCache,
  key: string,
  fields: GitHubPullRequestFields,
  startedAtMs: number,
): Promise<{ changed: boolean; stored: boolean }> {
  let stored = false;
  let changed = false;
  await cache.update<GitHubPullRequestFields | null>(key, (current) => {
    if (isOlderGitHubObject(current, fields)) return undefined;
    stored = true;
    const entry = githubPullRequestEntry({ ...current, ...fields });
    changed = JSON.stringify(current) !== JSON.stringify(entry.value);
    return entry;
  });
  if (stored) {
    await clearGitHubReviewAfterRead(cache, key, {
      review: fields.review,
      startedAtMs,
    });
  }
  return { changed, stored };
}

export async function writeGitHubPullRequestReviewState(
  cache: PluginCache,
  key: string,
  read: {
    draft: boolean;
    headSha: string;
    requestedReviewers: string[];
    review?: GitHubPullRequestFields["review"];
    startedAtMs: number;
    updatedAt: string;
  },
): Promise<boolean> {
  let changed = false;
  await cache.update<GitHubPullRequestFields | null>(key, (current) => {
    if (
      !current ||
      current.head?.sha !== read.headSha ||
      isOlderGitHubObject(current, { updated_at: read.updatedAt })
    ) {
      return undefined;
    }
    const value: GitHubPullRequestFields = {
      ...current,
      draft: read.draft,
      requested_reviewers: read.requestedReviewers.map((login) => ({ login })),
      ...(read.review !== undefined && { review: read.review }),
    };
    changed = JSON.stringify(current) !== JSON.stringify(value);
    return changed ? { ...GITHUB_PULL_REQUEST_CACHE, value } : undefined;
  });
  if (changed) {
    await clearGitHubReviewAfterRead(cache, key, {
      review: read.review,
      startedAtMs: read.startedAtMs,
    });
  }
  return changed;
}

export function isOlderGitHubObject(
  current: { updated_at?: string | undefined } | null | undefined,
  next: { updated_at?: string | undefined },
): boolean {
  return Boolean(
    current?.updated_at &&
    next.updated_at &&
    Date.parse(next.updated_at) < Date.parse(current.updated_at),
  );
}

export function mergeGitHubObject<
  T extends GitHubIssueFields | GitHubPullRequestFields,
>(current: T | null | undefined, payload: T): T | undefined {
  if (current === null) return undefined;
  if (isOlderGitHubObject(current, payload)) return undefined;
  return { ...current, ...payload };
}

export function mergeGitHubPullRequest(
  current: GitHubPullRequestFields | null | undefined,
  payload: GitHubPullRequestFields,
): { fields: GitHubPullRequestFields; patch: boolean } | undefined {
  const fields = mergeGitHubObject(current, payload);
  if (!fields) return undefined;
  const changed = (before?: string, after?: string) =>
    before !== undefined && after !== undefined && before !== after;
  const newHead = changed(current?.head?.sha, payload.head?.sha);
  const newPair = newHead || changed(current?.base?.ref, payload.base?.ref);
  if (fields.state !== "open") return { fields, patch: false };
  if (!newPair) {
    if (payload.mergeable !== null) return { fields, patch: false };
    const known = current?.mergeable;
    if (typeof known === "boolean") {
      return { fields: { ...fields, mergeable: known }, patch: false };
    }
  }
  return {
    fields: {
      ...fields,
      checks: newHead ? "pending" : (fields.checks ?? "pending"),
      mergeable: "pending",
    },
    patch: true,
  };
}
