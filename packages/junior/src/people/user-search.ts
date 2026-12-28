import type { JuniorDatabase } from "@/db/db";
import type { User } from "@sentry/junior-plugin-api";
import { readThreadAccessFromSql } from "@/threads/access";
import { throwApiError } from "@/operations/http";
import type { UserSearchQuery, UserSearchResult } from "./schema/user-search";
import {
  readUserSearchFromSql,
  type UserSearchTarget,
} from "./user-search.query";

export async function searchUsersForViewer(
  db: JuniorDatabase,
  viewer: User,
  query: UserSearchQuery,
): Promise<UserSearchResult[]> {
  return await readUserSearchFromSql(db, {
    limit: query.limit,
    query: query.q,
    target: await readUserSearchTarget(db, viewer, query),
  });
}

async function readUserSearchTarget(
  db: JuniorDatabase,
  viewer: User,
  query: UserSearchQuery,
): Promise<UserSearchTarget> {
  const { threadId } = query;
  const access = (await readThreadAccessFromSql(db, [threadId], viewer)).get(
    threadId,
  );
  if (!access?.canViewPrivateContent || !access.rootThreadId) {
    throwApiError(404, "Thread not found.");
  }
  return { rootThreadId: access.rootThreadId };
}
