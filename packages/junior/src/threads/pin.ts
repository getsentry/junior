import type { User } from "@sentry/junior-plugin-api";
import { and, count, eq, isNotNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { setSpanAttributes } from "@/chat/logging";
import { setArchivedAt } from "@/threads/sql/thread-tree";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
import { throwApiError } from "@/api/http";
import type {
  PinThreadBody,
  PinThreadResponse,
  ReorderPinnedThreadsBody,
  ReorderPinnedThreadsResponse,
} from "./schema/pin";
import { readThreadAccessFromSql } from "./access";

export async function pinThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
  body: PinThreadBody,
): Promise<PinThreadResponse> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    const result = await setPin(db, viewer, conversationId, body.pinned);
    recordPinUsage(
      body.pinned ? "pin" : "unpin",
      await countViewerPins(db, viewer),
    );
    return result;
  });
}

function recordPinUsage(
  action: "pin" | "reorder" | "unpin",
  pinnedCount: number,
): void {
  setSpanAttributes({
    "app.conversation.pin.action": action,
    "app.conversation.pin.count": pinnedCount,
  });
}

async function countViewerPins(
  db: JuniorDatabase,
  viewer: User,
): Promise<number> {
  const [row] = await db
    .select({ pins: count() })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.userId, viewer.id),
        isNotNull(juniorThreadParticipants.pinnedAt),
      ),
    );
  return row?.pins ?? 0;
}

async function setPin(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
  pinned: boolean,
): Promise<PinThreadResponse> {
  const [conversation] = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      kind: juniorThreads.kind,
      lastActivityAt: juniorThreads.lastActivityAt,
      parentConversationId: juniorThreads.parentConversationId,
      rootConversationId: juniorThreads.rootConversationId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1)
    .for("no key update");
  if (!conversation) throwApiError(404, "Conversation not found.");
  if (conversation.parentConversationId) {
    throwApiError(
      409,
      `A child conversation cannot be pinned or unpinned. It uses its root's pin: ${conversation.rootConversationId ?? conversation.parentConversationId}.`,
    );
  }
  if (!pinned) {
    // oxlint-disable-next-line junior/touch-conversation-detail -- viewer marks are read on each request.
    await db
      .update(juniorThreadParticipants)
      .set({ pinnedAt: null, pinPosition: null })
      .where(
        and(
          eq(juniorThreadParticipants.userId, viewer.id),
          eq(juniorThreadParticipants.rootConversationId, conversationId),
        ),
      );
    return { pinnedAt: null };
  }

  if (conversation.archivedAt) {
    await setArchivedAt(db, [conversationId], null);
  }
  const pinnedAt = new Date();
  // oxlint-disable-next-line junior/touch-conversation-detail -- viewer marks are read on each request.
  await db
    .insert(juniorThreadParticipants)
    .values({
      lastMessageAt: conversation.lastActivityAt,
      pinnedAt,
      rootConversationId: conversationId,
      userId: viewer.id,
    })
    .onConflictDoUpdate({
      target: [
        juniorThreadParticipants.userId,
        juniorThreadParticipants.rootConversationId,
      ],
      set: { pinnedAt, pinPosition: null, leftAt: null },
    });
  return { pinnedAt: pinnedAt.toISOString() };
}

export async function reorderPinnedThreads(
  app: Pick<AppContext, "sql">,
  viewer: User,
  body: ReorderPinnedThreadsBody,
): Promise<ReorderPinnedThreadsResponse> {
  const ids = body.threadIds;
  const participants = juniorThreadParticipants;
  const positions = sql.join(
    ids.map((id, index) => sql`when ${id} then ${index}::integer`),
    sql` `,
  );
  const updated = await app.sql
    .db()
    .update(participants)
    .set({
      pinPosition: sql`case ${participants.rootConversationId} ${positions} else ${participants.pinPosition} + ${ids.length}::integer end`,
    })
    .where(
      and(eq(participants.userId, viewer.id), isNotNull(participants.pinnedAt)),
    )
    .returning({ rootConversationId: participants.rootConversationId });
  recordPinUsage("reorder", updated.length);
  const updatedIds = new Set(updated.map((row) => row.rootConversationId));
  return { threadIds: ids.filter((id) => updatedIds.has(id)) };
}
