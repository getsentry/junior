import { sql, type SQL } from "drizzle-orm";
import { costMicroUsdExpr } from "@/threads/aggregate";
import { juniorThreads } from "@/db/schema";

export function threadCostOf(threadId: SQL | string): SQL<number | null> {
  return sql`(select ${costMicroUsdExpr(juniorThreads.usage)} from ${juniorThreads} where ${juniorThreads.threadId} = ${threadId})`;
}
