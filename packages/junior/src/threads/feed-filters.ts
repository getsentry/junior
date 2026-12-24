import { and, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { threadAncestorsOrSelf } from "@/threads/sql/subtree";
import { spaceRootIds } from "@/threads/sql/space-root";
import { juniorCodeChanges, juniorThreads } from "@/db/schema";
import type { ThreadFeedCursor } from "./feed-cursor";
import {
  threadIsMemberRoot,
  threadRootIsNotLeft,
  type ThreadMember,
  threadVisibleTo,
} from "./membership";

export const threadActivityCursor = sql<string>`to_char(${juniorThreads.lastActivityAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export function threadAfterFeedCursor(
  cursor: ThreadFeedCursor | undefined,
): SQL | undefined {
  return cursor
    ? sql<boolean>`(${juniorThreads.lastActivityAt} < ${cursor.at}::timestamptz or (${juniorThreads.lastActivityAt} = ${cursor.at}::timestamptz and ${juniorThreads.threadId} > ${cursor.threadId}))`
    : undefined;
}

export type ThreadFeedMembership =
  | { kind: "viewer"; userId: string }
  | { kind: "actorEmail"; email: string };

export function feedMember(filter: ThreadFeedMembership): ThreadMember {
  return filter.kind === "viewer"
    ? { userId: filter.userId }
    : { email: filter.email };
}

export function threadFeedMembershipFilter(
  status: "active" | "archived" | "all",
  filter: ThreadFeedMembership | undefined,
): SQL | undefined {
  if (!filter) return status === "archived" ? sql`false` : undefined;
  const member = feedMember(filter);
  return and(
    threadIsMemberRoot(member),
    status === "archived"
      ? isNotNull(juniorThreads.archivedAt)
      : status === "all"
        ? undefined
        : and(isNull(juniorThreads.archivedAt), threadRootIsNotLeft(member)),
  );
}

export function threadCodeRepositoryFilter(
  repositoryId: string,
  viewerUserId: string | undefined,
): SQL | undefined {
  return and(
    sql<boolean>`${juniorThreads.threadId} IN ${threadAncestorsOrSelf(
      sql`SELECT unnest(${juniorCodeChanges.threadIds})
        FROM ${juniorCodeChanges}
        WHERE ${juniorCodeChanges.repositoryId} = ${repositoryId}`,
    )}`,
    threadVisibleTo(juniorThreads, viewerUserId),
  );
}

export function threadSpaceFilter(
  spaceId: string,
  status: "active" | "archived" | "all",
  viewerUserId: string | undefined,
): SQL | undefined {
  return and(
    inArray(juniorThreads.parentThreadId, spaceRootIds(spaceId)),
    status === "archived"
      ? isNotNull(juniorThreads.archivedAt)
      : status === "active"
        ? isNull(juniorThreads.archivedAt)
        : undefined,
    threadVisibleTo(juniorThreads, viewerUserId),
  );
}
