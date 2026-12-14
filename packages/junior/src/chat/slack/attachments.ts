import type { Attachment } from "chat";
import type { MessageAttachment } from "@/chat/attachments/input";
import {
  AttachmentSourceUnavailableError,
  type ReadAttachmentSource,
} from "@/chat/attachments/source";
import {
  readPrivateSlackFile,
  SlackActionError,
  streamPrivateSlackFile,
} from "@/chat/slack/client";
import { and, eq, inArray, isNull, sql, type SQLWrapper } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorAttachments } from "@/db/schema";
import { threadDetailTouch } from "@/threads/sql/detail-version";
import { fileFields } from "@/chat/attachments/store";
import type { AppContext } from "@/app/context-types";

export async function recordSlackAttachment(args: {
  attachmentId: string;
  conversationId: string;
  db: JuniorSqlDatabase;
  visionSummary: string;
}): Promise<void> {
  const db = args.db.db();
  await db
    .with(threadDetailTouch(db, [args.conversationId]))
    .update(juniorAttachments)
    .set({ visionSummary: args.visionSummary })
    .where(
      and(
        eq(juniorAttachments.id, args.attachmentId),
        eq(juniorAttachments.conversationId, args.conversationId),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
}

export async function readAttachmentVisionSummary(args: {
  attachmentId: string;
  conversationId: string;
  db: JuniorSqlDatabase;
}): Promise<string | null | undefined> {
  const [row] = await args.db
    .db()
    .select({ visionSummary: juniorAttachments.visionSummary })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.id, args.attachmentId),
        eq(juniorAttachments.conversationId, args.conversationId),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
  return row?.visionSummary;
}

export async function matchSlackAttachments(args: {
  conversationId: string;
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
        eq(juniorAttachments.conversationId, args.conversationId),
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
  conversationId: string | SQLWrapper,
) {
  return db
    .select({
      version: sql<string>`coalesce(md5(string_agg(concat(${juniorAttachments.id}, ':', ${juniorAttachments.storageKey} is null), ',' order by ${juniorAttachments.id})), '')`,
    })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.conversationId, conversationId),
        eq(juniorAttachments.provider, "slack"),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
}

export function getSlackFileId(attachment: Attachment): string | undefined {
  const metadataId = attachment.fetchMetadata?.["fileId"];
  if (metadataId) return metadataId;
  const match = (
    attachment.url ??
    attachment.fetchMetadata?.["url"] ??
    ""
  ).match(/(?:^|[-/])(F[A-Z0-9]+)(?:[-/]|$)/);
  return match?.[1];
}

export function slackAttachmentSourceReader(
  app: Pick<AppContext, "config">,
): ReadAttachmentSource {
  return async (source) => {
    const unavailable = (cause?: unknown) =>
      new AttachmentSourceUnavailableError(
        "The Slack file was deleted, or this app can no longer access it.",
        { cause },
      );
    if (source.provider !== "slack") throw unavailable();
    const file = await readPrivateSlackFile(app, source.id);
    if (!file) throw unavailable();
    return {
      bytes: file.bytes,
      open: async () => {
        try {
          return await streamPrivateSlackFile(app, file.url);
        } catch (error) {
          if (
            error instanceof SlackActionError &&
            (error.code === "not_found" || error.statusCode === 403)
          ) {
            throw unavailable(error);
          }
          throw error;
        }
      },
    };
  };
}
