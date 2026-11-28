import pg from "pg";
import { onTestFinished } from "vitest";

/**
 * Remove the column statistics of `tables` when the test ends. The shared
 * setup truncates the rows before the next test, but not their statistics,
 * and the plans of later tests would use them. It connects on its own, since
 * the test may have closed the product's database by now.
 */
export function forgetStatisticsWhenTestEnds(tables: readonly string[]): void {
  onTestFinished(async () => {
    const client = new pg.Client({
      connectionString: process.env["DATABASE_URL"],
    });
    await client.connect();
    try {
      await client.query(
        "delete from pg_statistic where starelid = any($1::regclass[])",
        [tables],
      );
    } finally {
      await client.end();
    }
  });
}
