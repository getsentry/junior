import { and, desc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import {
  THREAD_FEED_MEDIA_LIMIT,
  type ThreadFeedMedia,
} from "@/threads/schema/feed";
import type { JuniorDatabase } from "@/db/db";
import { isFileAttachment } from "@/chat/attachments/store";
import { juniorAttachments, juniorThreads } from "@/db/schema";

export function feedMediaSql(
  db: JuniorDatabase,
): SQL<ThreadFeedMedia[] | null> {
  const recentFiles = db
    .select({
      contentType: juniorAttachments.contentType,
      createdAt: juniorAttachments.createdAt,
      filename: juniorAttachments.title,
      id: juniorAttachments.id,
    })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.threadId, juniorThreads.threadId),
        isFileAttachment,
        isNotNull(juniorAttachments.storageKey),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    )
    .orderBy(desc(juniorAttachments.createdAt), desc(juniorAttachments.id))
    .limit(THREAD_FEED_MEDIA_LIMIT)
    .as("recent_files");
  const files = db
    .select({
      files: sql`jsonb_agg(jsonb_build_object('contentType', ${recentFiles.contentType}, 'filename', ${recentFiles.filename}, 'id', ${recentFiles.id}) order by ${recentFiles.createdAt} desc, ${recentFiles.id} desc)`,
    })
    .from(recentFiles);
  return sql<ThreadFeedMedia[] | null>`(${files})`;
}
