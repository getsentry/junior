import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import {
  ACTIVITY_PREVIEW_MAX_LENGTH,
  activityPreviewText,
} from "@/api/schema/activity-preview-text";
import type { ThreadActivityPreview } from "./schema/thread";

/**
 * The latest non-empty message with one role in the outer Conversation. It
 * walks `junior_conversation_events_message_role_idx` from the newest
 * message and stops at the first match.
 */
function latestMessage(
  db: JuniorDatabase,
  role: ThreadActivityPreview["role"],
) {
  const text = sql<string>`${juniorThreadEvents.payload}->>'text'`;
  return db
    .select({
      createdAt: juniorThreadEvents.createdAt,
      // One char past the limit, so the reader knows the text was cut.
      text: sql<string>`left(${text}, ${ACTIVITY_PREVIEW_MAX_LENGTH + 1})`.as(
        `${role}_text`,
      ),
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, juniorThreads.conversationId),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'role' = ${role}`,
        isNotNull(sql`nullif(btrim(${text}), '')`),
      ),
    )
    .orderBy(desc(juniorThreadEvents.createdAt), desc(juniorThreadEvents.seq))
    .limit(1)
    .as(`latest_${role}`);
}

/**
 * Return a query for the seq of the newest Message with one role in one
 * outer Conversation. The feed row's preview and participants come from
 * Messages, so it moves when they can change. It walks the same index as
 * the preview read, with no text check.
 */
export function latestMessageSeqQuery(
  db: JuniorDatabase,
  role: ThreadActivityPreview["role"],
  conversationId: SQLWrapper,
) {
  return db
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'role' = ${role}`,
      ),
    )
    .orderBy(desc(juniorThreadEvents.createdAt), desc(juniorThreadEvents.seq))
    .limit(1);
}

/** Read one recent assistant message, or the latest user message, for each conversation. */
export async function readThreadActivityPreviews(
  db: JuniorDatabase,
  conversationIds: string[],
): Promise<Map<string, ThreadActivityPreview>> {
  if (conversationIds.length === 0) return new Map();

  const assistant = latestMessage(db, "assistant");
  const user = latestMessage(db, "user");
  const rows = await db
    .select({
      conversationId: juniorThreads.conversationId,
      assistantAt: assistant.createdAt,
      assistantText: assistant.text,
      userAt: user.createdAt,
      userText: user.text,
    })
    .from(juniorThreads)
    .leftJoinLateral(assistant, sql`true`)
    .leftJoinLateral(user, sql`true`)
    .where(inArray(juniorThreads.conversationId, conversationIds));

  const previews = new Map<string, ThreadActivityPreview>();
  for (const row of rows) {
    const preview: ThreadActivityPreview | undefined =
      row.assistantAt && row.assistantText !== null
        ? {
            createdAt: row.assistantAt.toISOString(),
            role: "assistant",
            text: activityPreviewText(row.assistantText),
          }
        : row.userAt && row.userText !== null
          ? {
              createdAt: row.userAt.toISOString(),
              role: "user",
              text: activityPreviewText(row.userText),
            }
          : undefined;
    if (preview) previews.set(row.conversationId, preview);
  }
  return previews;
}
