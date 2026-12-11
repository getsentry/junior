import type pg from "pg";

const TEST_DATABASE_RESET_LOCK_ID = 287442;
const SCHEMA_NAME = "public";

export interface ResetPostgresTestDatabaseOptions {
  /** Add rows that migrations seed again, in the reset transaction. */
  afterTruncate?(client: pg.PoolClient): Promise<void>;
}

function isRetryableResetError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "40P01" || error.code === "55P03")
  );
}

async function truncateTables(
  client: pg.PoolClient,
  options: ResetPostgresTestDatabaseOptions,
): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [
      TEST_DATABASE_RESET_LOCK_ID,
    ]);
    // TRUNCATE gives a table an empty file and no planner stats, so a table
    // still in that state is skipped. Rows that another transaction has not
    // committed yet also grow the file.
    const tableRows = await client.query<{ qualified_name: string }>(
      `
SELECT format('%I.%I', n.nspname, c.relname) AS qualified_name
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1
  AND c.relkind = 'r'
  AND (
    pg_relation_size(c.oid) > 0
    OR c.relpages <> 0
    OR c.reltuples <> -1
    OR c.relallvisible <> 0
  )
ORDER BY c.relname ASC
`,
      [SCHEMA_NAME],
    );
    const tableNames = tableRows.rows.map((row) => row.qualified_name);
    if (tableNames.length > 0) {
      await client.query(`TRUNCATE TABLE ${tableNames.join(", ")} CASCADE`);
      // TRUNCATE keeps planner stats, such as from an ANALYZE in an earlier
      // test, so statement costs would depend on the tests before. Deleting
      // them needs a superuser, as CI and compose.yaml run Postgres.
      await client.query(
        `
DELETE FROM pg_catalog.pg_statistic
WHERE starelid IN (
  SELECT oid FROM pg_catalog.pg_class WHERE relnamespace = $1::regnamespace
)
`,
        [SCHEMA_NAME],
      );
      await client.query(
        `
DELETE FROM pg_catalog.pg_statistic_ext_data
WHERE stxoid IN (
  SELECT oid FROM pg_catalog.pg_statistic_ext
  WHERE stxnamespace = $1::regnamespace
)
`,
        [SCHEMA_NAME],
      );
      await options.afterTruncate?.(client);
    }

    const sequenceRows = await client.query<{ qualified_name: string }>(
      `
SELECT format('%I.%I', sequence_schema, sequence_name) AS qualified_name
FROM information_schema.sequences
WHERE sequence_schema = $1
ORDER BY sequence_name ASC
`,
      [SCHEMA_NAME],
    );
    if (sequenceRows.rows.length > 0) {
      await client.query(
        sequenceRows.rows
          .map(
            ({ qualified_name: sequenceName }) =>
              `ALTER SEQUENCE ${sequenceName} RESTART WITH 1;`,
          )
          .join("\n"),
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * Empty every table in a worker database and restart its sequences. Only
 * tables that a test wrote, or that have planner stats, are truncated.
 */
export async function resetPostgresTestDatabase(
  pool: pg.Pool,
  options: ResetPostgresTestDatabaseOptions = {},
): Promise<void> {
  const client = await pool.connect();
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- Retry only after the attempt before fails.
        await truncateTables(client, options);
        return;
      } catch (error) {
        if (attempt >= 2 || !isRetryableResetError(error)) {
          throw error;
        }
        // oxlint-disable-next-line no-await-in-loop -- Retry only after the attempt before fails.
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  } finally {
    client.release();
  }
}
