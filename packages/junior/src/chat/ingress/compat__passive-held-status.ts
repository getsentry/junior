// Compat: delete with main's mailbox. Main keeps a held Slack thread message
// as pending mailbox work, so the Conversation reads `working` until the
// reply decision (src/chat/task-execution/state.ts:1475-1486). Core holds it
// outside SQL (slack-passive-route.ts), where status readers cannot see it.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { compat__coreWorkOpen } from "@/chat/conversations/sql/compat__core-work";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import { mainExecutionIsActiveSql } from "@/chat/conversations/sql/status";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { juniorConversations, juniorTurns } from "@/db/schema";

/**
 * Marks main's pending execution for a held message, as main's append does.
 * A queued or running core Turn already reads as work, so it is left as is.
 */
export async function compat__markHeldMessage(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<void> {
  const db = app.sql.db();
  const conversation = juniorConversations;
  const marked = await db
    .update(conversation)
    .set({ executionStatus: "pending", detailVersion: nextDetailVersion })
    .where(
      and(
        eq(conversation.conversationId, conversationId),
        sql`not ${mainExecutionIsActiveSql(conversation)}`,
        sql`not exists (select 1 from ${juniorTurns} where ${and(
          eq(juniorTurns.conversationId, conversation.conversationId),
          inArray(juniorTurns.state, ["queued", "running"]),
        )})`,
      ),
    )
    .returning({ conversationId: conversation.conversationId });
  await setConversationStatus(
    db,
    marked.map((row) => row.conversationId),
    { status: "working" },
  );
}

/**
 * Ends the pending execution once no held message waits for its decision,
 * and sets `idle` over `working` unless core work is open, as main's
 * `endedWork` (src/chat/conversations/sql/store.ts).
 */
export async function compat__clearHeldMessages(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<void> {
  const db = app.sql.db();
  const conversation = juniorConversations;
  const cleared = await db
    .update(conversation)
    .set({ executionStatus: "idle", detailVersion: nextDetailVersion })
    .where(
      and(
        eq(conversation.conversationId, conversationId),
        eq(conversation.executionStatus, "pending"),
      ),
    )
    .returning({ conversationId: conversation.conversationId });
  if (cleared.length === 0) return;
  if (await compat__coreWorkOpen(db, conversationId)) return;
  await setConversationStatus(db, [conversationId], {
    status: "idle",
    replaces: "working",
  });
}
