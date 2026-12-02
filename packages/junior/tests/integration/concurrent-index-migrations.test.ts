import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { migratePluginSchemas } from "@/chat/plugins/migrations";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";
import {
  createEmptyJuniorPostgresFixture,
  hasJuniorPostgresTestDatabase,
} from "../fixtures/sql";

const PLUGIN_NAME = "concurrent-index-test";
const INDEX_NAME = "concurrent_index_items_group_idx";
const CREATE_ITEMS = `CREATE TABLE "concurrent_index_items" ("id" integer PRIMARY KEY, "group_id" integer NOT NULL);`;
const CREATE_GROUP_INDEX = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX_NAME}" ON "concurrent_index_items" USING btree ("group_id");`;

/** Write migration folders as drizzle-kit does, named by their `when` second. */
async function writeMigrations(
  dir: string,
  migrations: readonly { sql: string; tag: string; when?: number }[],
): Promise<void> {
  await rm(dir, { force: true, recursive: true });
  for (const [idx, migration] of migrations.entries()) {
    const stamp = new Date(migration.when ?? (idx + 1) * 1000)
      .toISOString()
      .replace(/\D/g, "")
      .slice(0, 14);
    const folder = join(dir, `${stamp}_${migration.tag}`);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "migration.sql"), migration.sql);
  }
}

/** Apply the items table, then add migrations as a later release would. */
async function createItemsWithPendingMigration(
  sql: Parameters<typeof migratePluginSchemas>[0],
  pending: Parameters<typeof writeMigrations>[1] = [
    { sql: CREATE_GROUP_INDEX, tag: "0001_items_group_index" },
  ],
): Promise<{ dir: string; migrate(): Promise<unknown> }> {
  const dir = await mkdtemp(join(tmpdir(), "junior-concurrent-index-"));
  const roots = [{ dir, pluginName: PLUGIN_NAME }];
  await writeMigrations(dir, [{ sql: CREATE_ITEMS, tag: "0000_items" }]);
  await migratePluginSchemas(sql, roots);
  await writeMigrations(dir, [
    { sql: CREATE_ITEMS, tag: "0000_items" },
    ...pending,
  ]);
  return { dir, migrate: () => migratePluginSchemas(sql, roots) };
}

describe.skipIf(!hasJuniorPostgresTestDatabase())(
  "concurrent index migrations",
  () => {
    it("builds a pending index without blocking writes to its table", async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const writer = createPostgresJuniorSqlExecutor({
        connectionString: fixture.connectionString,
        statementTimeoutMs: 5_000,
      });
      const pending = await createItemsWithPendingMigration(fixture.sql);
      let finishWrite!: () => void;
      const writeFinished = new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      let writeStarted!: () => void;
      const writeOpen = new Promise<void>((resolve) => {
        writeStarted = resolve;
      });

      try {
        // A write transaction that stays open makes a plain CREATE INDEX wait
        // with its write-blocking lock, so later writes would wait behind it.
        const openWrite = writer.transaction(async () => {
          await writer.execute(
            `INSERT INTO "concurrent_index_items" VALUES (1, 1)`,
          );
          writeStarted();
          await writeFinished;
        });
        await writeOpen;
        const migration = pending.migrate();

        await vi.waitFor(
          async () => {
            const [build] = await writer.query<{ count: number }>(
              `SELECT count(*)::integer AS count
               FROM pg_stat_activity
               WHERE query LIKE 'CREATE INDEX CONCURRENTLY%'
                 AND wait_event_type = 'Lock'`,
            );
            expect(build?.count).toBe(1);
          },
          { timeout: 5_000 },
        );
        await expect(
          writer.execute(`INSERT INTO "concurrent_index_items" VALUES (2, 1)`),
        ).resolves.toBeUndefined();

        finishWrite();
        await openWrite;
        await expect(migration).resolves.toMatchObject({ migrated: 1 });
        const [index] = await writer.query<{ usable: boolean }>(
          `SELECT indisvalid AND indisready AS usable
           FROM pg_index
           WHERE indexrelid = to_regclass($1)`,
          [INDEX_NAME],
        );
        expect(index?.usable).toBe(true);
      } finally {
        finishWrite();
        await writer.close();
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    });

    it("drops an index outside a transaction", async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const pending = await createItemsWithPendingMigration(fixture.sql, [
        { sql: CREATE_GROUP_INDEX, tag: "0001_items_group_index" },
        {
          // Postgres rejects DROP INDEX CONCURRENTLY in a transaction.
          sql: `DROP INDEX CONCURRENTLY IF EXISTS "${INDEX_NAME}";`,
          tag: "0002_items_group_index_drop",
        },
      ]);

      try {
        await expect(pending.migrate()).resolves.toMatchObject({
          migrated: 2,
        });
        const [index] = await fixture.sql.query<{ name: string | null }>(
          `SELECT to_regclass($1)::text AS name`,
          [INDEX_NAME],
        );
        expect(index?.name).toBeNull();
      } finally {
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    });

    it("builds an index on a column that an earlier pending migration adds", async () => {
      const noteIndex = "concurrent_index_items_note_idx";
      const fixture = await createEmptyJuniorPostgresFixture();
      const pending = await createItemsWithPendingMigration(fixture.sql, [
        {
          sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "note" text;`,
          tag: "0001_items_note",
        },
        {
          sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${noteIndex}" ON "concurrent_index_items" USING btree ("note");`,
          tag: "0002_items_note_index",
        },
      ]);

      try {
        await fixture.sql.execute(
          `INSERT INTO "concurrent_index_items" VALUES (1, 1)`,
        );
        await expect(pending.migrate()).resolves.toMatchObject({
          migrated: 2,
        });
        const [index] = await fixture.sql.query<{ usable: boolean }>(
          `SELECT indisvalid AND indisready AS usable
           FROM pg_index
           WHERE indexrelid = to_regclass($1)`,
          [noteIndex],
        );
        expect(index?.usable).toBe(true);
      } finally {
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    });

    it("rejects a mixed migration and rebuilds an interrupted build", async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const pending = await createItemsWithPendingMigration(fixture.sql, [
        {
          sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "note" text;--> statement-breakpoint\n${CREATE_GROUP_INDEX}`,
          tag: "0001_items_group_index",
        },
      ]);

      try {
        await expect(pending.migrate()).rejects.toThrow(
          "must contain only CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS",
        );
        await writeMigrations(pending.dir, [
          { sql: CREATE_ITEMS, tag: "0000_items" },
          { sql: CREATE_GROUP_INDEX, tag: "0001_items_group_index" },
        ]);

        // A failed concurrent build leaves an invalid index with the name.
        await fixture.sql.execute(
          `INSERT INTO "concurrent_index_items" VALUES (1, 1), (2, 1)`,
        );
        await expect(
          fixture.sql.execute(
            `CREATE UNIQUE INDEX CONCURRENTLY "${INDEX_NAME}" ON "concurrent_index_items" ("group_id")`,
          ),
        ).rejects.toMatchObject({ code: "23505" });

        await expect(pending.migrate()).resolves.toMatchObject({
          migrated: 1,
        });
        const [index] = await fixture.sql.query<{
          definition: string;
          usable: boolean;
        }>(
          `SELECT pg_get_indexdef(indexrelid) AS definition,
                  indisvalid AND indisready AS usable
           FROM pg_index
           WHERE indexrelid = to_regclass($1)`,
          [INDEX_NAME],
        );
        expect(index).toEqual({
          definition: `CREATE INDEX ${INDEX_NAME} ON public.concurrent_index_items USING btree (group_id)`,
          usable: true,
        });
      } finally {
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    });

    it("applies a migration that merges after a newer one", async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const pending = await createItemsWithPendingMigration(fixture.sql, [
        {
          sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "note" text;`,
          tag: "0001_items_note",
          when: 3000,
        },
      ]);

      try {
        await expect(pending.migrate()).resolves.toMatchObject({
          migrated: 1,
        });
        // Another branch made its migration before the one that ran.
        await writeMigrations(pending.dir, [
          { sql: CREATE_ITEMS, tag: "0000_items" },
          {
            sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "label" text;`,
            tag: "0001_items_label",
            when: 2000,
          },
          {
            sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "note" text;`,
            tag: "0001_items_note",
            when: 3000,
          },
        ]);

        await expect(pending.migrate()).resolves.toMatchObject({
          existing: 2,
          migrated: 1,
        });
        await expect(
          fixture.sql.query(
            `SELECT "label", "note" FROM "concurrent_index_items"`,
          ),
        ).resolves.toEqual([]);
      } finally {
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    });

    it("upgrades a Drizzle 0.x migration table without replaying or skipping a migration", async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const pending = await createItemsWithPendingMigration(fixture.sql, [
        {
          sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "note" text;`,
          tag: "0001_items_note",
        },
      ]);

      try {
        const [{ tablename } = { tablename: "" }] = await fixture.sql.query<{
          tablename: string;
        }>(
          `SELECT tablename FROM pg_tables WHERE schemaname = 'drizzle' AND tablename LIKE '__drizzle_concurrent_index_test_%'`,
        );
        const table = `drizzle."${tablename}"`;
        // Drizzle 0.x has no name column and times from the journal in ms.
        await fixture.sql.execute(
          `ALTER TABLE ${table} DROP COLUMN name, DROP COLUMN applied_at`,
        );
        await fixture.sql.execute(
          `UPDATE ${table} SET created_at = created_at + 123`,
        );

        await expect(pending.migrate()).resolves.toMatchObject({
          existing: 1,
          migrated: 1,
        });
        await expect(
          fixture.sql.query(`SELECT name FROM ${table} ORDER BY id`),
        ).resolves.toEqual([
          { name: "19700101000001_0000_items" },
          { name: "19700101000002_0001_items_note" },
        ]);
      } finally {
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    });

    it("gives up a blocked table lock so app queries keep running, then retries", async () => {
      const fixture = await createEmptyJuniorPostgresFixture();
      const reader = createPostgresJuniorSqlExecutor({
        connectionString: fixture.connectionString,
      });
      const writer = createPostgresJuniorSqlExecutor({
        connectionString: fixture.connectionString,
        statementTimeoutMs: 10_000,
      });
      const pending = await createItemsWithPendingMigration(fixture.sql, [
        {
          sql: `ALTER TABLE "concurrent_index_items" ADD COLUMN "note" text;`,
          tag: "0001_items_note",
        },
      ]);
      let finishRead!: () => void;
      const readFinished = new Promise<void>((resolve) => {
        finishRead = resolve;
      });
      let readStarted!: () => void;
      const readOpen = new Promise<void>((resolve) => {
        readStarted = resolve;
      });

      try {
        // An open read transaction makes ALTER TABLE wait for its exclusive
        // lock, and every later query on the table queues behind that wait.
        const openRead = reader.transaction(async () => {
          await reader.query(`SELECT 1 FROM "concurrent_index_items"`);
          readStarted();
          await readFinished;
        });
        await readOpen;
        const migration = pending.migrate();
        await vi.waitFor(
          async () => {
            const [alter] = await reader.query<{ count: number }>(
              `SELECT count(*)::integer AS count
               FROM pg_stat_activity
               WHERE query LIKE 'ALTER TABLE "concurrent_index_items"%'
                 AND wait_event_type = 'Lock'`,
            );
            expect(alter?.count).toBe(1);
          },
          { timeout: 5_000 },
        );

        // The write runs once the migration gives up its lock wait, while
        // the read transaction still holds the table.
        await expect(
          writer.execute(`INSERT INTO "concurrent_index_items" VALUES (1, 1)`),
        ).resolves.toBeUndefined();

        finishRead();
        await openRead;
        await expect(migration).resolves.toMatchObject({ migrated: 1 });
        await expect(
          writer.query(`SELECT "note" FROM "concurrent_index_items"`),
        ).resolves.toEqual([{ note: null }]);
      } finally {
        finishRead();
        await reader.close();
        await writer.close();
        await fixture.close();
        await rm(pending.dir, { force: true, recursive: true });
      }
    }, 30_000);
  },
);
