import * as z from "zod";
import type { GitHubPullRequestFields } from "./object-cache.js";
import { githubErrorMessage } from "./tool-support/github-api.js";

const PULL_REQUESTS_PER_QUERY = 25;

export interface PullRequestRef {
  name: string;
  number: number;
  owner: string;
}

export function pullRequestRefFromCacheKey(
  key: string,
): PullRequestRef | undefined {
  const match = /^pulls:([^/#]+)\/([^/#]+)#(\d+)$/.exec(key);
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  return { name: match[2], number: Number(match[3]), owner: match[1] };
}

export function pullRequestChunks<T>(items: T[]): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += PULL_REQUESTS_PER_QUERY) {
    chunks.push(items.slice(start, start + PULL_REQUESTS_PER_QUERY));
  }
  return chunks;
}

export function pullRequestVariables(
  refs: PullRequestRef[],
): Record<string, number | string> {
  const variables: Record<string, number | string> = {};
  for (const [index, ref] of refs.entries()) {
    variables[`owner${index}`] = ref.owner;
    variables[`name${index}`] = ref.name;
    variables[`number${index}`] = ref.number;
  }
  return variables;
}

const aliasedResponseSchema = z.object({
  data: z
    .record(z.string(), z.object({ pullRequest: z.unknown() }).nullable())
    .nullable(),
});

export function aliasedPullRequests<T>(
  body: unknown,
  count: number,
  schema: z.ZodType<T>,
): Array<T | undefined> {
  const { data } = aliasedResponseSchema.parse(body);
  if (!data) {
    throw new Error(
      `GitHub pull request query failed: ${githubErrorMessage(body)}`,
    );
  }
  return Array.from({ length: count }, (_, index) => {
    const parsed = schema.safeParse(data[`p${index}`]?.pullRequest);
    return parsed.success ? parsed.data : undefined;
  });
}

const stateCount = z.object({
  count: z.number().int().nonnegative(),
  state: z.string(),
});
const rollupSchema = z
  .object({
    contexts: z.object({
      checkRunCountsByState: z.array(stateCount).nullable().optional(),
    }),
  })
  .nullable();
const commitsSchema = z.object({
  nodes: z
    .array(
      z
        .object({ commit: z.object({ statusCheckRollup: rollupSchema }) })
        .nullable(),
    )
    .nullable(),
});

const reviewDecisionSchema = z
  .enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"])
  .nullish();

export const pullRequestHeadFactsNodeSchema = z.object({
  commits: commitsSchema,
  databaseId: z.number().int().positive().nullish(),
  headRefOid: z.string(),
  latestOpinionatedReviews: z
    .object({
      nodes: z.array(
        z
          .object({
            author: z.object({ login: z.string() }).nullish(),
            state: z.string(),
          })
          .nullable(),
      ),
    })
    .nullish(),
  mergeable: z.enum(["CONFLICTING", "MERGEABLE", "UNKNOWN"]),
  reviewDecision: reviewDecisionSchema,
  reviewRequests: z
    .object({
      nodes: z
        .array(
          z
            .object({
              requestedReviewer: z
                .object({ login: z.string().optional() })
                .nullable(),
            })
            .nullable(),
        )
        .nullable(),
    })
    .nullable(),
  updatedAt: z.string(),
});

type HeadFactsNode = z.output<typeof pullRequestHeadFactsNodeSchema>;

export const pullRequestCardNodeSchema = pullRequestHeadFactsNodeSchema.extend({
  additions: z.number().int().nonnegative(),
  assignees: z.object({
    nodes: z.array(z.object({ login: z.string() }).nullable()).nullable(),
  }),
  author: z.object({ login: z.string() }).nullable(),
  baseRefName: z.string(),
  body: z.string(),
  changedFiles: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  headRefName: z.string(),
  isDraft: z.boolean(),
  isInMergeQueue: z.boolean(),
  merged: z.boolean(),
  number: z.number().int().positive(),
  state: z.enum(["CLOSED", "MERGED", "OPEN"]),
  title: z.string(),
  url: z.string(),
});

export function githubReviewDecision(
  decision: z.output<typeof reviewDecisionSchema>,
): Exclude<GitHubPullRequestFields["review"], null> {
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes_requested";
  return decision === "REVIEW_REQUIRED" ? "required" : undefined;
}

export function githubPullRequestReview(
  node: HeadFactsNode,
): GitHubPullRequestFields["review"] {
  const decision = githubReviewDecision(node.reviewDecision);
  if (decision) return decision;
  const states = (node.latestOpinionatedReviews?.nodes ?? []).map(
    (review) => review?.state,
  );
  if (states.includes("CHANGES_REQUESTED")) return "changes_requested";
  return states.includes("APPROVED") ? "approved" : null;
}

export function githubRequestedReviewers(
  node: HeadFactsNode,
): Array<{ login: string }> {
  return (node.reviewRequests?.nodes ?? []).flatMap((request) => {
    const login = request?.requestedReviewer?.login;
    return login ? [{ login }] : [];
  });
}

export function githubApprovers(node: HeadFactsNode): Array<{ login: string }> {
  return (node.latestOpinionatedReviews?.nodes ?? []).flatMap((review) => {
    const login = review?.author?.login;
    return review?.state === "APPROVED" && login ? [{ login }] : [];
  });
}

const PASSED_CHECK_RUNS = new Set(["NEUTRAL", "SKIPPED", "SUCCESS"]);
const PENDING_CHECK_RUNS = new Set([
  "IN_PROGRESS",
  "PENDING",
  "QUEUED",
  "REQUESTED",
  "WAITING",
]);

export function githubCheckCounts(
  commits: z.output<typeof commitsSchema>,
): NonNullable<Exclude<GitHubPullRequestFields["checks"], "pending">> {
  const counts = { failed: 0, passed: 0, pending: 0 };
  const contexts = commits.nodes?.[0]?.commit.statusCheckRollup?.contexts;
  for (const { count, state } of contexts?.checkRunCountsByState ?? []) {
    if (PASSED_CHECK_RUNS.has(state)) counts.passed += count;
    else if (PENDING_CHECK_RUNS.has(state)) counts.pending += count;
    else counts.failed += count;
  }
  return counts;
}

export function githubMergeable(
  value: z.output<typeof pullRequestHeadFactsNodeSchema>["mergeable"],
): boolean | null {
  return value === "UNKNOWN" ? null : value === "MERGEABLE";
}

export function githubPullRequestFieldsFromNode(
  node: z.output<typeof pullRequestCardNodeSchema>,
): GitHubPullRequestFields {
  return {
    additions: node.additions,
    approved_by: githubApprovers(node),
    assignees: (node.assignees.nodes ?? []).flatMap((user) =>
      user ? [{ login: user.login }] : [],
    ),
    base: { ref: node.baseRefName },
    body: node.body,
    changed_files: node.changedFiles,
    checks: githubCheckCounts(node.commits),
    deletions: node.deletions,
    draft: node.isDraft,
    in_merge_queue: node.isInMergeQueue,
    head: { ref: node.headRefName, sha: node.headRefOid },
    html_url: node.url,
    mergeable: githubMergeable(node.mergeable),
    merged: node.merged,
    number: node.number,
    requested_reviewers: githubRequestedReviewers(node),
    review: githubPullRequestReview(node),
    state: node.state === "OPEN" ? "open" : "closed",
    title: node.title,
    updated_at: node.updatedAt,
    user: node.author && { login: node.author.login },
  };
}
