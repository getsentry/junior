import { eq } from "drizzle-orm";
import { canReadThread } from "@/threads/access";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorAttachments } from "@/db/schema";
import {
  type AttachmentRecord,
  readLiveAttachment,
} from "@/chat/attachments/store";

export async function readAccessibleAttachment(args: {
  attachmentId: string;
  threadId: string;
  db: JuniorSqlDatabase;
}): Promise<AttachmentRecord | null> {
  const [row] = await args.db
    .db()
    .select({ threadId: juniorAttachments.threadId })
    .from(juniorAttachments)
    .where(eq(juniorAttachments.id, args.attachmentId));
  if (!row) return null;
  if (
    row.threadId !== args.threadId &&
    !(await canReadThread(args.db.db(), args.threadId, row.threadId))
  ) {
    return null;
  }
  return await readLiveAttachment({
    attachmentId: args.attachmentId,
    threadId: row.threadId,
    db: args.db,
  });
}
