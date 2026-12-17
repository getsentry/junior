import { writeThreadMetadata } from "@/threads/metadata/store";
import type { JuniorDatabase } from "@/db/db";

export async function storeThreadMetadataFixture(
  db: JuniorDatabase,
  input: {
    threadId: string;
    summary?: string;
    throughSeq?: number;
  },
): Promise<void> {
  await writeThreadMetadata(db, {
    threadId: input.threadId,
    summary: input.summary ?? "The requested work is complete.",
    throughSeq: input.throughSeq ?? 0,
  });
}
