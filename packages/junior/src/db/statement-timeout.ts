import { sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";

type JuniorTransaction = Parameters<
  Parameters<JuniorDatabase["transaction"]>[0]
>[0];

export async function withStatementTimeout<T>(
  db: JuniorDatabase,
  timeoutMs: number,
  callback: (tx: JuniorTransaction) => Promise<T>,
): Promise<T> {
  return await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`,
    );
    return await callback(tx);
  });
}
