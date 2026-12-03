import {
  createPostgresTestFixture,
  type PostgresTestFixture,
} from "@sentry/junior-testing/postgres/fixture";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { GitHubDb } from "../src/db/database";
import { juniorGitHubPullRequests } from "../src/db/schema";
import { githubInboxSubjectKinds } from "../src/inbox-subjects";
import { type MemoryCodeIndex, memoryCodeIndex } from "./code-index";

export type GitHubFixture = PostgresTestFixture<GitHubDb> & {
  /** Junior's code index, which core keeps next to the plugin tables. */
  codeIndex: MemoryCodeIndex;
};

/** Connect to this worker's migrated GitHub plugin database. */
export async function createGitHubFixture(): Promise<GitHubFixture> {
  const fixture = await createPostgresTestFixture((pool) =>
    drizzle({ client: pool }),
  );
  return { ...fixture, codeIndex: memoryCodeIndex() };
}

/**
 * The ask that the Inbox shows for a subject now, as core's
 * `junior_inbox_item_heads` reads it from the kind's registered `ask`.
 */
export async function shownAsk(
  fixture: Pick<GitHubFixture, "db">,
  subject: { id: string; kind: string },
): Promise<string | undefined> {
  const ask = githubInboxSubjectKinds.find(
    (kind) => kind.kind === subject.kind,
  )?.ask;
  if (!ask) return undefined;
  if ("label" in ask) return ask.label;
  const [row] = await fixture
    .db()
    .select({ value: juniorGitHubPullRequests.nextAction })
    .from(juniorGitHubPullRequests)
    .where(eq(juniorGitHubPullRequests.pullRequestId, subject.id));
  const value = row?.value;
  return (
    (value && Object.hasOwn(ask.labels, value)
      ? ask.labels[value]
      : undefined) ?? ask.defaultLabel
  );
}
