import type { JuniorSqlDatabase } from "@/db/db";

/** Serialize event sequence allocation with other conversation writes. */
export async function withThreadEventLock<T>(
  executor: JuniorSqlDatabase,
  threadId: string,
  callback: () => Promise<T>,
): Promise<T> {
  return executor.withLock(`junior_conversation:${threadId}`, callback);
}
