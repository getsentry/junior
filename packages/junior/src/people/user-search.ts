import type { JuniorDatabase } from "@/db/db";
import type { User } from "@sentry/junior-plugin-api";
import { readThreadAccessFromSql } from "@/threads/access";
import { throwApiError } from "@/api/http";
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
  const { threadId: conversationId } = query;
  const access = (
    await readThreadAccessFromSql(db, [conversationId], viewer)
  ).get(conversationId);
  if (!access?.canViewPrivateContent || !access.rootConversationId) {
    throwApiError(404, "Conversation not found.");
  }
  return { rootConversationId: access.rootConversationId };
}
