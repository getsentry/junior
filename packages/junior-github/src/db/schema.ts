import { sql } from "drizzle-orm";
import {
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import * as z from "zod";

export const githubPullRequestStateSchema = z.enum([
  "closed_unmerged",
  "merged",
  "open",
]);

export type GitHubPullRequestState = z.output<
  typeof githubPullRequestStateSchema
>;

export type GitHubPullRequestAction =
  | "mark_ready"
  | "merge"
  | "review"
  | "review_draft";

export const githubPullRequestCommitCompositionSchema = z.enum([
  "junior_only",
  "mixed",
]);

export type GitHubPullRequestCommitComposition = z.output<
  typeof githubPullRequestCommitCompositionSchema
>;

export interface GitHubConflictFix {
  atMs: number;
  headSha: string;
  itemId?: string;
}

export const juniorGitHubPullRequests = pgTable("junior_github_pull_requests", {
  pullRequestId: text("pull_request_id").primaryKey(),
  commitComposition:
    text("commit_composition").$type<GitHubPullRequestCommitComposition>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  nextAction: text("next_action").$type<GitHubPullRequestAction>(),
  readySyncRequests: integer("ready_sync_requests").notNull().default(0),
  readySyncId: integer("ready_sync_id"),
  readySyncAt: timestamp("ready_sync_at", { withTimezone: true }),
  conflictFixesResumedAt: timestamp("conflict_fixes_resumed_at", {
    withTimezone: true,
  }),
  conflictFixAskedAt: timestamp("conflict_fix_asked_at", {
    withTimezone: true,
  }),
  conflictFixes: jsonb("conflict_fixes")
    .$type<GitHubConflictFix[]>()
    .notNull()
    .default([]),
});

export const juniorGitHubPullRequestRequesters = pgTable(
  "junior_github_pull_request_requesters",
  {
    repositoryFullName: text("repository_full_name").notNull(),
    number: integer("number").notNull(),
    identityId: text("identity_id").notNull(),
    conversationId: text("conversation_id"),
    pullRequestId: text("pull_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.repositoryFullName, table.number, table.identityId],
    }),
    uniqueIndex("junior_github_pull_request_requesters_opener_id_uidx")
      .on(table.pullRequestId)
      .where(sql`${table.conversationId} is not null`),
  ],
);
