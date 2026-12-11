import { writeThreadMetadata } from "@/threads/metadata/store";
import type { JuniorDatabase } from "@/db/db";

/** Store Conversation metadata as the metadata task would after a Turn. */
export async function storeThreadMetadataFixture(
  db: JuniorDatabase,
  input: {
    conversationId: string;
    summary?: string;
    throughSeq?: number;
  },
): Promise<void> {
  await writeThreadMetadata(db, {
    conversationId: input.conversationId,
    summary: input.summary ?? "The requested work is complete.",
    throughSeq: input.throughSeq ?? 0,
  });
}
