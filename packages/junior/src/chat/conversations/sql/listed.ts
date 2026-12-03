import { and, isNull, not, type SQL } from "drizzle-orm";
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
 * Match Conversations that lists and searches may show: roots that are not
 * an unkept Quick question or a Space's root. Each list adds its own access
 * and scope filters. Structural root checks, such as retention, do not use
 * this.
 */
export function listedConversation(): SQL {
  return and(
    topLevelConversation(),
    // An unkept Quick question is a private side thread.
    isNull(juniorConversations.quickQuestionAt),
    notSpaceRoot(),
  )!;
}
