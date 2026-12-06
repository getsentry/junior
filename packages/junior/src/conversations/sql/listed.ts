import { and, isNull, ne, not, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { isSpaceRoot } from "@/chat/spaces/tree-space";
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

/**
 * Match Conversations that are not a Quick question. A Quick question is the
 * asker's private side thread, so lists leave it out.
 */
export function notQuickQuestion(conversation: { kind: AnyPgColumn }): SQL {
  // A writer of an older deploy can leave kind null, which `<>` alone drops.
  return or(
    isNull(conversation.kind),
    ne(conversation.kind, "quick_question"),
  )!;
}

/**
 * Match Conversations that lists and searches may show: roots that are not
 * a Quick question or a Space's root. Each list adds its own access
 * and scope filters. Structural root checks, such as retention, do not use
 * this.
 */
export function listedConversation(): SQL {
  return and(
    topLevelConversation(),
    notQuickQuestion(juniorConversations),
    notSpaceRoot(),
  )!;
}
