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

function latestMessage(
  db: JuniorDatabase,
  role: ThreadActivityPreview["role"],
) {
  const text = sql<string>`${juniorThreadEvents.payload}->>'text'`;
  return db
    .select({
      createdAt: juniorThreadEvents.createdAt,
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
