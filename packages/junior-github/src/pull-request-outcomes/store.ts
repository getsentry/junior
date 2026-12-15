import { and, eq, lte, sql } from "drizzle-orm";
import * as z from "zod";
import type { CodeChange, PluginCodeChanges } from "@sentry/junior-plugin-api";
import type { GitHubDb } from "../db/database.js";
import {
  type GitHubPullRequestAction,
  type GitHubPullRequestCommitComposition,
  githubPullRequestCommitCompositionSchema,
  githubPullRequestStateSchema,
  juniorGitHubPullRequests,
} from "../db/schema.js";

export const githubPullRequestOutcomeInputSchema = z
  .object({
    candidateOwned: z.boolean(),
    closedAt: z.date().optional(),
    commitComposition: githubPullRequestCommitCompositionSchema.optional(),
    mergedAt: z.date().optional(),
    number: z.number().int().positive(),
    openedAt: z.date(),
    pullRequestId: z.string().min(1),
    repositoryFullName: z.string().min(1),
    repositoryId: z.string().min(1),
    state: githubPullRequestStateSchema,
    title: z.string().min(1).optional(),
    updatedAt: z.date(),
  })
  .strict();

export type GitHubPullRequestOutcomeInput = z.output<
  typeof githubPullRequestOutcomeInputSchema
>;

export interface GitHubPullRequestConversationsInput {
  conversationIds: string[];
  pullRequestId: string;
}

export async function recordGitHubPullRequestOutcome(
  db: GitHubDb,
  input: GitHubPullRequestOutcomeInput,
): Promise<{
  applied: boolean;
  commitComposition: GitHubPullRequestCommitComposition | undefined;
}> {
  const outcome = githubPullRequestOutcomeInputSchema.parse(input);
  const t = juniorGitHubPullRequests;
  const values = {
    ...(outcome.commitComposition
      ? { commitComposition: outcome.commitComposition }
      : undefined),
    updatedAt: outcome.updatedAt,
  };
  const written = outcome.candidateOwned
    ? await db
        .insert(t)
        .values({ pullRequestId: outcome.pullRequestId, ...values })
        .onConflictDoUpdate({
          target: t.pullRequestId,
          set: values,
          where: lte(t.updatedAt, outcome.updatedAt),
        })
        .returning({ commitComposition: t.commitComposition })
    : await db
        .update(t)
        .set(values)
        .where(
          and(
            eq(t.pullRequestId, outcome.pullRequestId),
            lte(t.updatedAt, outcome.updatedAt),
          ),
        )
        .returning({ commitComposition: t.commitComposition });
  return {
    applied: written.length > 0,
    commitComposition: written[0]?.commitComposition ?? undefined,
  };
}

export async function findGitHubPullRequest(
  codeChanges: Pick<PluginCodeChanges, "list">,
  ref: { number: number; repositoryFullName: string },
): Promise<CodeChange | undefined> {
  const [change] = await codeChanges.list({
    repository: { name: ref.repositoryFullName, numbers: [ref.number] },
  });
  return change;
}

export async function claimGitHubPullRequestReadySync(
  db: GitHubDb,
  pullRequestId: string,
  options: { now: Date; staleMs: number },
): Promise<
  | {
      action: GitHubPullRequestAction | undefined;
      id: number;
      requests: number;
    }
  | "held"
  | undefined
> {
  const t = juniorGitHubPullRequests;
  const staleBefore = new Date(options.now.getTime() - options.staleMs);
  const free = sql`(${t.readySyncId} is null or ${t.readySyncAt} < ${staleBefore.toISOString()}::timestamptz)`;
  const [row] = await db
    .update(t)
    .set({
      readySyncRequests: sql`${t.readySyncRequests} + 1`,
      readySyncId: sql`case when ${free} then ${t.readySyncRequests} + 1 else ${t.readySyncId} end`,
      readySyncAt: sql`case when ${free} then ${options.now.toISOString()}::timestamptz else ${t.readySyncAt} end`,
    })
    .where(eq(t.pullRequestId, pullRequestId))
    .returning({
      action: t.nextAction,
      id: t.readySyncId,
      requests: t.readySyncRequests,
    });
  if (!row) return undefined;
  if (row.id !== row.requests) return "held";
  return {
    action: row.action ?? undefined,
    id: row.id,
    requests: row.requests,
  };
}

export async function setGitHubPullRequestNextAction(
  db: GitHubDb,
  pullRequestId: string,
  action: GitHubPullRequestAction | undefined,
): Promise<void> {
  await db
    .update(juniorGitHubPullRequests)
    .set({ nextAction: action ?? null })
    .where(eq(juniorGitHubPullRequests.pullRequestId, pullRequestId));
}

export async function releaseGitHubPullRequestReadySync(
  db: GitHubDb,
  pullRequestId: string,
  claim: { id: number; requests: number },
): Promise<number | undefined> {
  const t = juniorGitHubPullRequests;
  const claimed = and(
    eq(t.pullRequestId, pullRequestId),
    eq(t.readySyncId, claim.id),
  );
  const released = await db
    .update(t)
    .set({ readySyncAt: null, readySyncId: null })
    .where(and(claimed, eq(t.readySyncRequests, claim.requests)))
    .returning({ pullRequestId: t.pullRequestId });
  if (released.length > 0) return undefined;
  const [row] = await db
    .select({ requests: t.readySyncRequests })
    .from(t)
    .where(claimed);
  return row?.requests;
}
