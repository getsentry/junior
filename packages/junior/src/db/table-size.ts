import { metrics } from "@/chat/sentry";
import type { JuniorSqlMigrationExecutor } from "./db";

interface TableSizeRow {
  table: string;
  rows: number | string;
  bytes: number | string;
}

interface IndexReadRow {
  table: string;
  index: string;
  tuplesRead: number | string;
  heapFetches: number | string;
}

export async function reportTableSizes(
  executor: JuniorSqlMigrationExecutor,
): Promise<void> {
  const tables = await executor.query<TableSizeRow>(`
SELECT
  c.relname AS "table",
  c.reltuples AS "rows",
  pg_total_relation_size(c.oid) AS "bytes"
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema()
  AND c.relkind IN ('r', 'p')
  AND c.relname LIKE 'junior\\_%' ESCAPE '\\'
`);
  for (const table of tables) {
    const attributes = { "db.collection.name": table.table };
    const rows = Number(table.rows);
    if (rows >= 0) {
      metrics.gauge("db.table.rows", rows, { attributes });
    }
    metrics.gauge("db.table.size", Number(table.bytes), {
      unit: "byte",
      attributes,
    });
  }
  const indexes = await executor.query<IndexReadRow>(`
SELECT
  relname AS "table",
  indexrelname AS "index",
  idx_tup_read AS "tuplesRead",
  idx_tup_fetch AS "heapFetches"
FROM pg_stat_user_indexes
WHERE schemaname = current_schema()
  AND relname LIKE 'junior\\_%' ESCAPE '\\'
`);
  for (const index of indexes) {
    const attributes = {
      "db.collection.name": index.table,
      "app.db.index.name": index.index,
    };
    metrics.gauge("db.index.tuples_read", Number(index.tuplesRead), {
      attributes,
    });
    metrics.gauge("db.index.heap_fetches", Number(index.heapFetches), {
      attributes,
    });
  }
}
