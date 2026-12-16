import { and, eq, inArray, sql } from "drizzle-orm";
import * as z from "zod";
import { juniorThreadEvents } from "@/db/schema";
import type { JuniorDatabase } from "@/db/db";

const reactionPayloadSchema = z.object({
  messageId: z.string(),
  emoji: z.string(),
});

export async function readMessageReactions(
  db: JuniorDatabase,
  threadId: string,
  messageIds: readonly string[],
): Promise<Map<string, string[]>> {
  const reactions = new Map<string, string[]>();
  if (messageIds.length === 0) return reactions;
  const rows = await db
    .select({ payload: juniorThreadEvents.payload })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, threadId),
        eq(juniorThreadEvents.type, "reaction_added"),
        inArray(sql<string>`${juniorThreadEvents.payload}->>'messageId'`, [
          ...messageIds,
        ]),
      ),
    )
    .orderBy(juniorThreadEvents.seq);
  for (const { payload } of rows) {
    const { messageId, emoji } = reactionPayloadSchema.parse(payload);
    const emojis = reactions.get(messageId) ?? [];
    if (!emojis.includes(emoji)) emojis.push(emoji);
    reactions.set(messageId, emojis);
  }
  return reactions;
}
