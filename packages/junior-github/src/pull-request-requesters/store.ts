import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
} from "drizzle-orm";
import type { GitHubDb } from "../db/database.js";
import { juniorGitHubPullRequestRequesters } from "../db/schema.js";

const table = juniorGitHubPullRequestRequesters;

export async function recordGitHubPullRequestOpener(
  db: GitHubDb,
  input: {
    conversationId: string;
    createdAt: Date;
    identityId: string;
    number: number;
    pullRequestId?: string | undefined;
    repositoryFullName: string;
  },
): Promise<void> {
  const repositoryFullName = input.repositoryFullName.toLowerCase();
  const pullRequestId = input.pullRequestId ?? null;
  await db
    .insert(table)
    .values({
      conversationId: input.conversationId,
      createdAt: input.createdAt,
      identityId: input.identityId,
      number: input.number,
      pullRequestId,
      repositoryFullName,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [table.repositoryFullName, table.number, table.identityId],
      set: {
        conversationId: input.conversationId,
        createdAt: input.createdAt,
        ...(pullRequestId ? { pullRequestId } : undefined),
      },
    });
  await db
    .delete(table)
    .where(
      and(
        eq(table.repositoryFullName, repositoryFullName),
        eq(table.number, input.number),
        lt(table.createdAt, input.createdAt),
      ),
    );
}

export async function recordGitHubPullRequestRequester(
  db: GitHubDb,
  input: {
    identityId: string;
    number: number;
    repositoryFullName: string;
  },
): Promise<void> {
  const now = new Date();
  await db
    .insert(table)
    .values({
      createdAt: now,
      identityId: input.identityId,
      number: input.number,
      repositoryFullName: input.repositoryFullName.toLowerCase(),
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [table.repositoryFullName, table.number, table.identityId],
      set: { updatedAt: now },
    });
}

export interface GitHubPullRequestOpener {
  conversationId?: string;
  identityId: string;
  pullRequestId?: string;
}

export async function listGitHubPullRequestOpeners(
  db: GitHubDb,
  input: { numbers: number[]; repositoryFullName: string },
): Promise<Map<number, GitHubPullRequestOpener>> {
  const openers = new Map<number, GitHubPullRequestOpener>();
  if (input.numbers.length === 0) return openers;
  const rows = await db
    .select()
    .from(table)
    .where(
      and(
        eq(table.repositoryFullName, input.repositoryFullName.toLowerCase()),
        inArray(table.number, [...new Set(input.numbers)]),
      ),
    )
    .orderBy(asc(table.createdAt));
  for (const row of rows) {
    if (!openers.has(row.number)) {
      openers.set(row.number, {
        identityId: row.identityId,
        ...(row.conversationId
          ? { conversationId: row.conversationId }
          : undefined),
        ...(row.pullRequestId
          ? { pullRequestId: row.pullRequestId }
          : undefined),
      });
    }
  }
  return openers;
}

export async function findGitHubPullRequestConversation(
  db: GitHubDb,
  pullRequestId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ conversationId: table.conversationId })
    .from(table)
    .where(
      and(
        eq(table.pullRequestId, pullRequestId),
        isNotNull(table.conversationId),
      ),
    )
    .limit(1);
  return row?.conversationId ?? undefined;
}

export async function recordGitHubPullRequestOpenerId(
  db: GitHubDb,
  input: {
    conversationId: string;
    number: number;
    pullRequestId: string;
    repositoryFullName: string;
  },
): Promise<void> {
  await db
    .update(table)
    .set({ pullRequestId: input.pullRequestId, updatedAt: new Date() })
    .where(
      and(
        eq(table.repositoryFullName, input.repositoryFullName.toLowerCase()),
        eq(table.number, input.number),
        eq(table.conversationId, input.conversationId),
        isNull(table.pullRequestId),
      ),
    );
}

export async function wasGitHubPullRequestOpenedIn(
  db: GitHubDb,
  input: { conversationId: string; pullRequestId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ number: table.number })
    .from(table)
    .where(
      and(
        eq(table.conversationId, input.conversationId),
        eq(table.pullRequestId, input.pullRequestId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function listGitHubPullRequestRequesters(
  db: GitHubDb,
  input: { numbers: number[]; repositoryFullName: string },
): Promise<Map<number, string[]>> {
  const requesters = new Map<number, string[]>();
  if (input.numbers.length === 0) return requesters;
  const rows = await db
    .select({ identityId: table.identityId, number: table.number })
    .from(table)
    .where(
      and(
        eq(table.repositoryFullName, input.repositoryFullName.toLowerCase()),
        inArray(table.number, [...new Set(input.numbers)]),
      ),
    );
  for (const row of rows) {
    requesters.set(row.number, [
      ...(requesters.get(row.number) ?? []),
      row.identityId,
    ]);
  }
  return requesters;
}

export interface GitHubPullRequestRef {
  number: number;
  repositoryFullName: string;
}

export async function listGitHubPullRequestsWithRequesters(
  db: GitHubDb,
  input: { after?: GitHubPullRequestRef | undefined; limit: number },
): Promise<GitHubPullRequestRef[]> {
  const { after } = input;
  return await db
    .selectDistinct({
      number: table.number,
      repositoryFullName: table.repositoryFullName,
    })
    .from(table)
    .where(
      after
        ? or(
            gt(table.repositoryFullName, after.repositoryFullName),
            and(
              eq(table.repositoryFullName, after.repositoryFullName),
              gt(table.number, after.number),
            ),
          )
        : undefined,
    )
    .orderBy(asc(table.repositoryFullName), asc(table.number))
    .limit(input.limit);
}
