import { and, eq, inArray, isNull, sql, type SQLWrapper } from "drizzle-orm";
import type { MessageAttachment } from "@/chat/attachments/input";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  fileFields,
  storeAttachment,
  type AttachmentFile,
} from "@/chat/attachments/store";
import { logWarn } from "@/chat/logging";
import type { BaseContext } from "@/base-context";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorAttachments } from "@/db/schema";
import { threadDetailTouch } from "@/db/thread-detail-version";

export async function recordSlackAttachment(args: {
  attachmentId: string;
  threadId: string;
  db: JuniorSqlDatabase;
  visionSummary: string;
}): Promise<void> {
  const db = args.db.db();
  await db
    .with(threadDetailTouch(db, [args.threadId]))
    .update(juniorAttachments)
    .set({ visionSummary: args.visionSummary })
    .where(
      and(
        eq(juniorAttachments.id, args.attachmentId),
        eq(juniorAttachments.threadId, args.threadId),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
}

export async function readAttachmentVisionSummary(args: {
  attachmentId: string;
  threadId: string;
  db: JuniorSqlDatabase;
}): Promise<string | null | undefined> {
  const [row] = await args.db
    .db()
    .select({ visionSummary: juniorAttachments.visionSummary })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.id, args.attachmentId),
        eq(juniorAttachments.threadId, args.threadId),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
  return row?.visionSummary;
}

export async function matchSlackAttachments(args: {
  threadId: string;
  db: JuniorSqlDatabase;
  providerIds: string[];
}): Promise<Array<MessageAttachment & { providerId: string | null }>> {
  if (args.providerIds.length === 0) return [];
  const rows = await args.db
    .db()
    .select({
      id: juniorAttachments.id,
      providerId: juniorAttachments.providerId,
      bytes: juniorAttachments.bytes,
      contentType: juniorAttachments.contentType,
      storageKey: juniorAttachments.storageKey,
      storageProvider: juniorAttachments.storageProvider,
      title: juniorAttachments.title,
    })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.threadId, args.threadId),
        eq(juniorAttachments.provider, "slack"),
        inArray(juniorAttachments.providerId, args.providerIds),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
  return rows.map((row) => {
    const { bytes, contentType, filename } = fileFields(row);
    const attachment = {
      bytes,
      contentType,
      filename,
      id: row.id,
      providerId: row.providerId,
    };
    return row.storageKey === null
      ? { ...attachment, pending: true as const }
      : attachment;
  });
}

export function slackAttachmentsVersionQuery(
  db: JuniorDatabase,
  threadId: string | SQLWrapper,
) {
  return db
    .select({
      version: sql<string>`coalesce(md5(string_agg(concat(${juniorAttachments.id}, ':', ${juniorAttachments.storageKey} is null), ',' order by ${juniorAttachments.id})), '')`,
    })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.threadId, threadId),
        eq(juniorAttachments.provider, "slack"),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
}

export async function storeSlackFile(
  app: Pick<BaseContext, "sql">,
  args: {
    threadId: string;
    file: AttachmentFile;
    storage: AttachmentStorage;
  },
): Promise<string | undefined> {
  try {
    const stored = await storeAttachment({
      threadId: args.threadId,
      db: app.sql,
      file: args.file,
      storage: args.storage,
    });
    return stored.id;
  } catch (error) {
    logWarn("attachment.storage.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
      "app.file.mime_type": args.file.mimeType,
      "file.name": args.file.filename,
    });
    return undefined;
  }
}
