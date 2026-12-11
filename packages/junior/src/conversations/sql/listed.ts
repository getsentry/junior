import { and, isNull, not, notInArray, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { UNLISTED_KINDS } from "@/conversations/kind-behavior";
import { isSpaceRoot } from "@/spaces/tree-space";
import { juniorConversations } from "@/db/schema";

/** Match top-level Conversations: tree roots, with no parent. */
export function topLevelConversation(): SQL {
  return isNull(juniorConversations.parentConversationId);
}

/**
 * Match Conversations that are not a Space's root. Its Space's page opens
 * the root, so lists leave it out.
 */
export function notSpaceRoot(): SQL {
  return not(isSpaceRoot(juniorConversations));
}

/** Match Conversations of a kind that lists show. See `UNLISTED_KINDS`. */
export function listedKind(conversation: { kind: AnyPgColumn }): SQL {
  // A writer of an older deploy can leave kind null, which `not in` drops.
  return or(
    isNull(conversation.kind),
    notInArray(conversation.kind, [...UNLISTED_KINDS]),
  )!;
}

/**
 * Match Conversations that lists and searches may show: roots of a listed
 * kind that are not a Space's root. Each list adds its own access
 * and scope filters. Structural root checks, such as retention, do not use
 * this.
 */
export function listedConversation(): SQL {
  return and(
    topLevelConversation(),
    listedKind(juniorConversations),
    notSpaceRoot(),
  )!;
}
