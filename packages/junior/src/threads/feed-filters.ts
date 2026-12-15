import { and, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { threadAncestorsOrSelf } from "@/threads/sql/subtree";
import { spaceRootIds } from "@/spaces/tree-space";
import { juniorCodeChanges, juniorThreads } from "@/db/schema";
import {
  threadIsMemberRoot,
  threadRootIsNotLeft,
  type ThreadMember,
  threadVisibleTo,
} from "./membership";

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
    sql<boolean>`${juniorThreads.conversationId} IN ${threadAncestorsOrSelf(
      sql`SELECT unnest(${juniorCodeChanges.conversationIds})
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
    inArray(juniorThreads.parentConversationId, spaceRootIds(spaceId)),
    status === "archived"
      ? isNotNull(juniorThreads.archivedAt)
      : status === "active"
        ? isNull(juniorThreads.archivedAt)
        : undefined,
    threadVisibleTo(juniorThreads, viewerUserId),
  );
}
