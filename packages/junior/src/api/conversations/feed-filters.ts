import { and, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { conversationAncestorsOrSelf } from "@/chat/conversations/sql/subtree";
import { spaceRootIds } from "@/chat/spaces/tree-space";
import { juniorCodeChanges, juniorConversations } from "@/db/schema";
import {
  conversationIsMemberRoot,
  conversationIsNotUnsubscribedRoot,
  type ConversationMember,
  conversationVisibleTo,
} from "./membership";

/** Whose feed a read lists: the viewer's, or a person's by email. */
export type ConversationFeedMembership =
  | { kind: "viewer"; userId: string }
  | { kind: "actorEmail"; email: string };

/** The member that a feed membership filter matches. */
export function feedMember(
  filter: ConversationFeedMembership,
): ConversationMember {
  return filter.kind === "viewer"
    ? { userId: filter.userId }
    : { email: filter.email };
}

/** Keep the roots that a feed membership finds, with the status asked for. */
export function conversationFeedMembershipFilter(
  status: "active" | "archived" | "all",
  filter: ConversationFeedMembership | undefined,
): SQL | undefined {
  if (!filter) return status === "archived" ? sql`false` : undefined;
  const member = feedMember(filter);
  return and(
    conversationIsMemberRoot(member),
    status === "archived"
      ? isNotNull(juniorConversations.archivedAt)
      : status === "all"
        ? undefined
        : // An unsubscribed person still finds the conversation in archived
          // and search results. Contract: `subscription.ts`.
          and(
            isNull(juniorConversations.archivedAt),
            conversationIsNotUnsubscribedRoot(member),
          ),
  );
}

/**
 * Keep top-level conversations linked to one code repository. A code change
 * can link a child conversation, so linked ids resolve to their ancestors,
 * and the list keeps the top-level one. Private roots stay visible only to
 * their members.
 */
export function conversationCodeRepositoryFilter(
  repositoryId: string,
  viewerUserId: string | undefined,
): SQL | undefined {
  return and(
    sql<boolean>`${juniorConversations.conversationId} IN ${conversationAncestorsOrSelf(
      sql`SELECT unnest(${juniorCodeChanges.conversationIds})
        FROM ${juniorCodeChanges}
        WHERE ${juniorCodeChanges.repositoryId} = ${repositoryId}`,
    )}`,
    conversationVisibleTo(juniorConversations, viewerUserId),
  );
}

/**
 * Keep the Space root's children in one Space with the status that the viewer
 * may find. A private Space shows its work only to its members.
 */
export function conversationSpaceFilter(
  spaceId: string,
  status: "active" | "archived" | "all",
  viewerUserId: string | undefined,
): SQL | undefined {
  return and(
    inArray(juniorConversations.parentConversationId, spaceRootIds(spaceId)),
    status === "archived"
      ? isNotNull(juniorConversations.archivedAt)
      : status === "active"
        ? isNull(juniorConversations.archivedAt)
        : undefined,
    conversationVisibleTo(juniorConversations, viewerUserId),
  );
}
