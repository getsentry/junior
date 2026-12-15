import { eq } from "drizzle-orm";
import { canReadThread } from "@/threads/access";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorAttachments } from "@/db/schema";
import { type AttachmentRecord, readLiveAttachment } from "./store";

export async function readAccessibleAttachment(args: {
  attachmentId: string;
  conversationId: string;
  db: JuniorSqlDatabase;
}): Promise<AttachmentRecord | null> {
  const [row] = await args.db
    .db()
    .select({ conversationId: juniorAttachments.conversationId })
    .from(juniorAttachments)
    .where(eq(juniorAttachments.id, args.attachmentId));
  if (!row) return null;
  if (
    row.conversationId !== args.conversationId &&
    !(await canReadThread(
      args.db.db(),
      args.conversationId,
      row.conversationId,
    ))
  ) {
    return null;
  }
  return await readLiveAttachment({
    attachmentId: args.attachmentId,
    conversationId: row.conversationId,
    db: args.db,
  });
}
