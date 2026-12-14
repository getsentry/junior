import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorAttachments,
  juniorThreadEvents,
  juniorMessageAttachments,
} from "@/db/schema";
import { batchMessageLinks, urlAttachmentId } from "../message-links";
import { threadDetailTouch } from "./detail-version";

type EventRow = {
  conversationId: string;
  createdAt: Date;
  payload: Record<string, unknown>;
  seq: number;
  type: string;
};

async function readEditedMessageSeqs(
  executor: JuniorSqlDatabase,
  conversationId: string,
  rows: readonly EventRow[],
): Promise<Map<string, number>> {
  const messageIds = rows.flatMap(({ payload, type }) =>
    type === "message_updated" && typeof payload["messageId"] === "string"
      ? [payload["messageId"]]
      : [],
  );
  if (messageIds.length === 0) return new Map();
  const e = juniorThreadEvents;
  const messageId = sql<string>`${e.payload}->>'messageId'`;
  const stored = await executor
    .db()
    .select({ messageId, seq: e.seq })
    .from(e)
    .where(
      and(
        eq(e.conversationId, conversationId),
        eq(e.type, "message"),
        inArray(messageId, messageIds),
      ),
    )
    .orderBy(desc(e.seq));
  return new Map(stored.map((row) => [row.messageId, row.seq]));
}

export async function writeMessageLinks(
  executor: JuniorSqlDatabase,
  conversationId: string,
  rows: readonly EventRow[],
): Promise<void> {
  const { links, replacedSeqs } = batchMessageLinks(
    rows,
    await readEditedMessageSeqs(executor, conversationId, rows),
  );
  const db = executor.db();
  if (replacedSeqs.length > 0) {
    await db
      .delete(juniorMessageAttachments)
      .where(
        and(
          eq(juniorMessageAttachments.conversationId, conversationId),
          inArray(juniorMessageAttachments.seq, replacedSeqs),
        ),
      );
  }
  await insertLinks(executor, conversationId, links);
}

async function insertLinks(
  executor: JuniorSqlDatabase,
  conversationId: string,
  links: ReadonlyArray<{
    createdAt: Date;
    position: number | null;
    seq: number;
    url: string;
  }>,
): Promise<void> {
  if (links.length === 0) return;
  const db = executor.db();
  const withIds = links.map((link) => ({
    ...link,
    attachmentId: urlAttachmentId(conversationId, link.url),
  }));
  const attachments = new Map(
    withIds.map((link) => [
      link.attachmentId,
      {
        conversationId,
        createdAt: link.createdAt,
        id: link.attachmentId,
        kind: "url",
        url: link.url,
      },
    ]),
  );
  await db
    .with(threadDetailTouch(db, [conversationId]))
    .insert(juniorAttachments)
    .values([...attachments.values()])
    .onConflictDoNothing({ target: juniorAttachments.id });
  await db
    .insert(juniorMessageAttachments)
    .values(
      withIds.map(({ attachmentId, position, seq }) => ({
        attachmentId,
        conversationId,
        position,
        seq,
      })),
    )
    .onConflictDoNothing();
}

export async function deleteMessageLinks(
  executor: JuniorSqlDatabase,
  conversationIds: readonly string[],
): Promise<void> {
  await executor
    .db()
    .delete(juniorMessageAttachments)
    .where(
      inArray(juniorMessageAttachments.conversationId, [...conversationIds]),
    );
}
