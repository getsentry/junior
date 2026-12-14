import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { threadUsageCostExpr } from "@/threads/aggregate";
import { juniorThreads } from "@/db/schema";
import { usdToMicroUsdSql } from "@/db/micro-usd";

export function costMicroUsdExpr(usage: AnyPgColumn): SQL<number | null> {
  return usdToMicroUsdSql(threadUsageCostExpr(usage));
}

export function threadCostOf(conversationId: SQL | string): SQL<number | null> {
  return sql`(select ${costMicroUsdExpr(juniorThreads.usage)} from ${juniorThreads} where ${juniorThreads.conversationId} = ${conversationId})`;
}
