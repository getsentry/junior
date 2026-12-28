import { fileURLToPath } from "node:url";
import { getTableColumns, getTableName } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it, vi } from "vitest";
import { migrateSchema } from "@/threads/sql/migrations";
import type { JuniorSqlMigrationExecutor } from "@/db/db";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";
import { createAppSql } from "@/chat/db";
import { loadConfig } from "@/config";
import { juniorSqlSchema as schema } from "@/db/schema";
import {
  buildJuniorSqlThread,
  createEmptyJuniorPostgresFixture,
  createEmptyJuniorSqlFixture,
  hasJuniorPostgresTestDatabase,
} from "../fixtures/sql";
import { RETIRED_INBOX_ITEM_COLUMNS } from "../fixtures/thread-sql-migrations";

const coreMigrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL("../../migrations", import.meta.url)),
});

async function expectNoDrizzleMigrationState(
  executor: JuniorSqlMigrationExecutor,
): Promise<void> {
  const [state] = await executor.query<{ schemaExists: boolean }>(`
SELECT EXISTS (
  SELECT 1
  FROM pg_namespace
  WHERE nspname = 'drizzle'
) AS "schemaExists"
`);
  expect(state?.schemaExists).toBe(false);
}

describe("conversation SQL local mode", () => {
  it("creates migrated tables matching the Drizzle schema", async () => {
    const fixture = await createEmptyJuniorSqlFixture();

    try {
      await migrateSchema(fixture.sql);

      const rows = await fixture.sql.query<{
        column_name: string;
        table_name: string;
      }>(
        `
SELECT c.table_name, c.column_name
FROM information_schema.columns c
JOIN information_schema.tables t
  ON t.table_schema = c.table_schema AND t.table_name = c.table_name
WHERE c.table_schema = 'public'
  AND c.table_name LIKE 'junior_%'
  AND t.table_type = 'BASE TABLE'
ORDER BY c.table_name ASC, c.ordinal_position ASC
`,
      );
      const actual = new Map<string, string[]>();
      for (const row of rows) {
        actual.set(row.table_name, [
          ...(actual.get(row.table_name) ?? []),
          row.column_name,
        ]);
      }
      const expected = new Map(
        Object.values(schema).map((table) => [
          getTableName(table),
          Object.values(getTableColumns(table))
            .map((column) => column.name)
            .sort(),
        ]),
      );

      for (const columns of actual.values()) columns.sort();
      actual.delete("junior_conversation_briefs");
      actual.set(
        "junior_thread_embeddings",
        (actual.get("junior_thread_embeddings") ?? []).filter(
          (column) => column !== "brief_version",
        ),
      );
      actual.set(
        "junior_inbox_items",
        (actual.get("junior_inbox_items") ?? []).filter(
          (column) => !RETIRED_INBOX_ITEM_COLUMNS.includes(column),
        ),
      );
      expect(actual).toEqual(expected);
      expect(actual.has("junior_conversation_inbound_messages")).toBe(false);

      const indexRows = await fixture.sql.query<{ indexname: string }>(
        `
SELECT indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname LIKE 'junior_%'
ORDER BY indexname ASC
`,
      );
      const indexNames = indexRows.map((row) => row.indexname);
      expect(indexNames).toEqual(
        expect.arrayContaining([
          "junior_threads_actor_activity_idx",
          "junior_threads_destination_activity_idx",
          "junior_threads_last_activity_idx",
          "junior_conversations_pkey",
          "junior_threads_root_idx",
          "junior_thread_events_message_search_idx",
          "junior_destinations_pkey",
          "junior_destinations_provider_destination_uidx",
          "junior_identities_kind_provider_idx",
          "junior_identities_pkey",
          "junior_identities_provider_subject_uidx",
          "junior_identities_user_idx",
          "junior_identities_verified_email_idx",
          "junior_users_pkey",
          "junior_users_primary_email_normalized_uidx",
        ]),
      );

      const constraintRows = await fixture.sql.query<{
        constraint_name: string;
        constraint_type: string;
        table_name: string;
      }>(
        `
SELECT table_name, constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE table_schema = 'public'
  AND table_name LIKE 'junior_%'
ORDER BY table_name ASC, constraint_name ASC
`,
      );
      expect(constraintRows).toEqual(
        expect.arrayContaining([
          {
            table_name: "junior_threads",
            constraint_name: "junior_conversations_pkey",
            constraint_type: "PRIMARY KEY",
          },
        ]),
      );
      expect(
        constraintRows.some(
          (row) => row.table_name === "junior_conversation_inbound_messages",
        ),
      ).toBe(false);
    } finally {
      await fixture.close();
    }
  });

  it("keeps core migrations separate from another Drizzle journal", async () => {
    const fixture = await createEmptyJuniorSqlFixture();

    try {
      await fixture.sql.execute("CREATE SCHEMA IF NOT EXISTS drizzle");
      await fixture.sql.execute(`
CREATE TABLE drizzle.__drizzle_migrations (
  id SERIAL PRIMARY KEY,
  hash TEXT NOT NULL,
  created_at BIGINT
)
`);
      await fixture.sql.execute(`
INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
VALUES ('host-migration', 9999999999999)
`);

      await migrateSchema(fixture.sql);

      const [host] = await fixture.sql.query<{ count: number }>(
        "SELECT count(*)::integer AS count FROM drizzle.__drizzle_migrations",
      );
      const [core] = await fixture.sql.query<{ count: number }>(
        "SELECT count(*)::integer AS count FROM drizzle.__drizzle_junior_core",
      );
      expect(host?.count).toBe(1);
      expect(core?.count).toBe(coreMigrations.length);
    } finally {
      await fixture.close();
    }
  });

  it.skipIf(!hasJuniorPostgresTestDatabase())(
    "cancels runtime queries after the configured statement timeout, and turns off a role default only for migration sessions",
    async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const executor = createPostgresJuniorSqlExecutor({
        connectionString: fixture.connectionString,
        statementTimeoutMs: 10,
      });

      try {
        await expect(
          executor.query("SELECT pg_sleep(0.05)"),
        ).rejects.toMatchObject({ code: "57014" });

        await executor.execute(
          `ALTER ROLE CURRENT_USER IN DATABASE "${fixture.databaseName}" SET statement_timeout = 10`,
        );
        const runtime = createAppSql(
          loadConfig({
            env: {
              DATABASE_URL: fixture.connectionString,
              JUNIOR_ENCRYPTION_KEY_ID: process.env["JUNIOR_ENCRYPTION_KEY_ID"],
              JUNIOR_ENCRYPTION_KEYS: process.env["JUNIOR_ENCRYPTION_KEYS"],
              JUNIOR_SQL_STATEMENT_TIMEOUT_MS: "0",
            },
          }).sql,
        );
        const migration = createPostgresJuniorSqlExecutor({
          connectionString: fixture.connectionString,
          migrationSession: true,
        });
        try {
          await expect(
            runtime.query("SELECT pg_sleep(0.05)"),
          ).rejects.toMatchObject({ code: "57014" });
          await expect(
            migration.query("SELECT pg_sleep(0.05)"),
          ).resolves.toHaveLength(1);
        } finally {
          await runtime.close();
          await migration.close();
          await executor.execute(
            `ALTER ROLE CURRENT_USER IN DATABASE "${fixture.databaseName}" RESET statement_timeout`,
          );
        }
      } finally {
        await executor.close();
        await fixture.close();
      }
    },
  );

  it.skipIf(!hasJuniorPostgresTestDatabase())(
    "serializes concurrent core migrations",
    async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const second = createPostgresJuniorSqlExecutor({
        connectionString: fixture.connectionString,
      });

      try {
        await Promise.all([
          fixture.sql.query("SELECT 1"),
          second.query("SELECT 1"),
        ]);

        await Promise.all([migrateSchema(fixture.sql), migrateSchema(second)]);
        const [journal] = await fixture.sql.query<{ count: number }>(
          "SELECT count(*)::integer AS count FROM drizzle.__drizzle_junior_core",
        );
        expect(journal?.count).toBe(coreMigrations.length);
      } finally {
        await second.close();
        await fixture.close();
      }
    },
  );

  it("runs migrations and stores metadata through the Drizzle schema", async () => {
    const fixture = await createEmptyJuniorSqlFixture();

    try {
      const migrationLock = vi.spyOn(fixture.sql, "withMigrationLock");
      await expect(migrateSchema(fixture.sql)).resolves.toEqual({
        existing: 0,
        migrated: coreMigrations.length,
        scanned: coreMigrations.length,
      });
      expect(migrationLock).toHaveBeenCalledOnce();

      migrationLock.mockClear();
      await expect(migrateSchema(fixture.sql)).resolves.toEqual({
        existing: coreMigrations.length,
        migrated: 0,
        scanned: coreMigrations.length,
      });
      expect(migrationLock).not.toHaveBeenCalled();

      const thread = buildJuniorSqlThread({
        threadId: "slack:C123:1718123456.000000",
      });

      await fixture.sql.execute(
        `
INSERT INTO junior_threads (
  thread_id,
  source,
  destination_json,
  actor_json,
  channel_name,
  title,
  created_at,
  last_activity_at,
  updated_at
) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9)
`,
        [
          thread.threadId,
          thread.source,
          JSON.stringify(thread.destination),
          JSON.stringify(thread.actor),
          thread.channelName,
          thread.title,
          thread.createdAt.toISOString(),
          thread.lastActivityAt.toISOString(),
          thread.updatedAt.toISOString(),
        ],
      );

      const rows = await fixture.sql.query<{
        channel_name: string;
        thread_id: string;
        destination_json: unknown;
        actor_json: unknown;
        source: string;
        title: string;
      }>(
        `
SELECT thread_id, source, destination_json, actor_json, channel_name, title
FROM junior_threads
WHERE thread_id = $1
`,
        ["slack:C123:1718123456.000000"],
      );
      const [migrationRows] = await fixture.sql.query<{ count: number }>(
        "SELECT count(*)::integer AS count FROM drizzle.__drizzle_junior_core",
      );

      expect(migrationRows?.count).toBe(coreMigrations.length);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        thread_id: "slack:C123:1718123456.000000",
        source: "slack",
        channel_name: "eng-runtime",
        title: "Metadata migration test",
        destination_json: {
          channelId: "C123",
          platform: "slack",
          teamId: "T123",
        },
        actor_json: {
          platform: "slack",
          slackUserId: "U123",
          teamId: "T123",
        },
      });
    } finally {
      await fixture.close();
    }
  });

  it.skipIf(!hasJuniorPostgresTestDatabase())(
    "requires the bridge release for existing pre-Drizzle tables",
    async () => {
      const fixture = await createEmptyJuniorSqlFixture();

      try {
        await fixture.sql.execute(`
CREATE TABLE junior_conversations (
  conversation_id TEXT PRIMARY KEY
)
`);

        await expect(migrateSchema(fixture.sql)).rejects.toThrow(
          "Stop old workers, install @sentry/junior@0.107.1, run `junior upgrade`, then restore this version",
        );
        await expectNoDrizzleMigrationState(fixture.sql);
      } finally {
        await fixture.close();
      }
    },
  );
});
