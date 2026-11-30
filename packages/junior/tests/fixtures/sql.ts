import { type AppContext } from "@/app/context";
import type { juniorConversations } from "@/db/schema";
import type { JuniorDatabase, JuniorSqlExecutor } from "@/db/db";
import {
  createLocalPgliteFixture,
  type LocalPgliteFixture,
} from "@sentry/junior-testing/pglite";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import pg from "pg";
import { afterAll, beforeEach, inject } from "vitest";
import {
  getPostgresWorkerDatabaseUrl,
  parsePostgresHarnessConfig,
  resetPostgresTestDatabase,
} from "@sentry/junior-testing/postgres";
import {
  createEmptyJuniorSqlFixture as createEmptyPostgresJuniorSqlFixture,
  createMigratedJuniorSqlFixture,
  type JuniorPostgresDatabaseFixture,
  hasJuniorPostgresTestDatabase as hasJuniorPostgresTestDatabaseFixture,
} from "./postgres/fixture";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { applyMigrations } from "@/db/migrate";
export type JuniorSqlConversationInsert =
  typeof juniorConversations.$inferInsert;

export interface LocalJuniorSqlFixture {
  client?: LocalPgliteFixture<JuniorDatabase>["client"];
  sql: JuniorSqlExecutor;
  close(): Promise<void>;
}

/** Return whether tests use the shared Postgres harness. */
export function hasJuniorPostgresTestDatabase(): boolean {
  return hasJuniorPostgresTestDatabaseFixture();
}

async function createPgliteJuniorSqlFixture(): Promise<LocalJuniorSqlFixture> {
  const fixture = await createLocalPgliteFixture<PgliteDatabase>();
  const sql: JuniorSqlExecutor = {
    close: () => fixture.close(),
    db: () => fixture.db(),
    execute: (statement, params) => fixture.execute(statement, params),
    migrate: (config) => applyMigrations(sql, config),
    query: <T = unknown>(statement: string, params?: readonly unknown[]) =>
      fixture.query<T>(statement, params),
    // PGlite has one session, so a transaction stands in for a discarded connection.
    queryIsolated: <T = unknown>(
      statement: string,
      params?: readonly unknown[],
    ) => fixture.transaction(() => fixture.query<T>(statement, params)),
    transaction: (callback) => fixture.transaction(callback),
    withLock: (lockName, callback) => fixture.withLock(lockName, callback),
    withMigrationLock: (_migrationTable, callback) => callback(),
  };
  return {
    client: fixture.client,
    sql,
    close: () => fixture.close(),
  };
}

/**
 * Opt the tests of this file or `describe` into the per-worker test
 * database. Each test starts with empty tables. Call it at file or describe
 * scope. Without a Postgres harness, it does nothing.
 */
export function useDatabase(): void {
  const harness = inject("juniorPostgresHarness");
  if (!harness) {
    return;
  }
  let pool: pg.Pool | undefined;
  beforeEach(async ({ task }) => {
    task.meta.database = true;
    pool ??= await openResetPool(harness);
    await resetPostgresTestDatabase(pool, {
      // Migration 0069 creates the system Identity. Truncation removes it, so
      // add it again like a migrated database has it.
      afterTruncate: async (client) => {
        await client.query(`
INSERT INTO "junior_identities" (
  "id", "kind", "provider", "provider_tenant_id", "provider_subject_id",
  "display_name", "created_at", "updated_at"
)
VALUES (
  'system', 'system', 'junior', '', 'system', 'System',
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
`);
      },
    });
  });
  afterAll(async () => {
    await pool?.end();
  });
}

async function openResetPool(harness: unknown): Promise<pg.Pool> {
  const pool = new pg.Pool({
    connectionString: await getPostgresWorkerDatabaseUrl(
      parsePostgresHarnessConfig(harness),
    ),
    max: 1,
  });
  pool.on("error", (error) => {
    console.warn(`Postgres reset pool client failed: ${error.message}`);
  });
  return pool;
}

/** Create an isolated fixture with the current Junior schema. */
export async function createJuniorSqlFixture(): Promise<LocalJuniorSqlFixture> {
  if (hasJuniorPostgresTestDatabase()) {
    return await createMigratedJuniorSqlFixture();
  }
  const fixture = await createPgliteJuniorSqlFixture();
  await migrateSchema(fixture.sql);
  return fixture;
}

/** Create an empty committed database for migration contract tests. */
export async function createEmptyJuniorSqlFixture(): Promise<LocalJuniorSqlFixture> {
  if (hasJuniorPostgresTestDatabase()) {
    return await createEmptyPostgresJuniorSqlFixture();
  }
  return await createPgliteJuniorSqlFixture();
}

/** Create an empty Postgres database for connection-level migration tests. */
export async function createEmptyJuniorPostgresFixture(): Promise<JuniorPostgresDatabaseFixture> {
  if (!hasJuniorPostgresTestDatabase()) {
    throw new Error("Postgres test database is required");
  }
  return await createEmptyPostgresJuniorSqlFixture();
}

/**
 * Use the test app's SQL connection for API boundary tests. The app owns the
 * pool and closes it when the test ends, so `close` leaves it open.
 */
export function createConfiguredJuniorSqlFixture(
  app: AppContext,
): LocalJuniorSqlFixture {
  return {
    sql: app.sql,
    close: () => Promise.resolve(),
  };
}

/**
 * Build a conversation record row for tests that need scalable SQL fixtures.
 */
export function buildJuniorSqlConversation(
  overrides: Partial<JuniorSqlConversationInsert> = {},
): JuniorSqlConversationInsert {
  const now = new Date("2026-06-11T12:00:00.000Z");
  const conversationId =
    overrides.conversationId ?? "slack:C123:1718123456.000000";
  if (
    overrides.parentConversationId &&
    overrides.rootConversationId === undefined
  ) {
    throw new Error("Child conversation fixtures require rootConversationId");
  }

  return {
    conversationId,
    rootConversationId: conversationId,
    source: "slack",
    destination: {
      channelId: "C123",
      platform: "slack",
      teamId: "T123",
    },
    actor: {
      platform: "slack",
      slackUserId: "U123",
      teamId: "T123",
    },
    channelName: "eng-runtime",
    title: "Metadata migration test",
    createdAt: now,
    lastActivityAt: now,
    updatedAt: now,
    executionStatus: "idle",
    ...overrides,
  };
}
