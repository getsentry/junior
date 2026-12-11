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

/** Whose feed a read lists: the viewer's, or a person's by email. */
export type ThreadFeedMembership =
  | { kind: "viewer"; userId: string }
  | { kind: "actorEmail"; email: string };

/** The member that a feed membership filter matches. */
export function feedMember(filter: ThreadFeedMembership): ThreadMember {
  return filter.kind === "viewer"
    ? { userId: filter.userId }
    : { email: filter.email };
}

/** Keep the roots that a feed membership finds, with the status asked for. */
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
        : // A person who left still finds the conversation in archived
          // and search results. Contract: `participation.ts`.
          and(isNull(juniorThreads.archivedAt), threadRootIsNotLeft(member)),
  );
}

/**
 * Keep top-level conversations linked to one code repository. A code change
 * can link a child conversation, so linked ids resolve to their ancestors,
 * and the list keeps the top-level one. Private roots stay visible only to
 * their members.
 */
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

/**
 * Keep the Space root's children in one Space with the status that the viewer
 * may find. A private Space shows its work only to its members.
 */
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
