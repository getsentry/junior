import type { JuniorSqlDatabase } from "@/db/db";

export async function withThreadEventLock<T>(
  executor: JuniorSqlDatabase,
  conversationId: string,
  callback: () => Promise<T>,
): Promise<T> {
  return executor.withLock(`junior_conversation:${conversationId}`, callback);
}
