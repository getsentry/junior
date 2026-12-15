import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

const MICRO_USD_PER_USD = 1_000_000;

export function usdToMicroUsd(usd: number): number {
  return Math.round(usd * MICRO_USD_PER_USD);
}

export function usdToMicroUsdUnbiased(usd: number): number {
  return Math.floor(usd * MICRO_USD_PER_USD + Math.random());
}

export function microUsdToUsd(microUsd: number): number {
  return microUsd / MICRO_USD_PER_USD;
}

export function usdToMicroUsdSql(usd: SQL): SQL<number | null> {
  return sql`round(${usd} * 1000000)::bigint`;
}

export function microUsdToUsdSql(microUsd: SQL): SQL<number | null> {
  return sql`(${microUsd}) / 1000000.0::double precision`;
}

export function microUsdSql(microUsd: SQL | AnyPgColumn): SQL<number | null> {
  return sql<number | null>`(${microUsd})::bigint`.mapWith(Number);
}
