import { turnBehavior } from "@/threads/kind-behavior";
import path from "node:path";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { createMemoryStore, type MemoryDb } from "@/chat/memory/store";
import { defineJuniorPlugins } from "@/plugins";
import { getPluginTools } from "@/chat/plugin-hooks/tools";
import { migratePluginSchemas } from "@/chat/plugins/migrations";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrateSchema } from "@/threads/sql/migrations";
import { webActorFromUser } from "@/chat/actor";
import {
  createThreadId,
  recordWebThreadActivity,
} from "@/threads/actions/web-input";
import { readActorIdentity, resolveViewerUser } from "@/chat/identities/viewer";
import { readPluginUserPage } from "@/chat/plugin-hooks/user-pages";
import { migratePluginsToSql } from "@/cli/upgrade/migrations/plugin-sql";
import { runUpgrade } from "@/cli/upgrade";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";
import {
  createEmptyJuniorPostgresFixture,
  createEmptyJuniorSqlFixture,
  useDatabase,
} from "../fixtures/sql";
import {
  createSlackSource,
  createWebSource,
  defineJuniorPlugin,
} from "@sentry/junior-plugin-api";
import { useAppContext } from "../fixtures/app-context";

useDatabase();

const testApp = useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

function githubMigrationsDir(): string {
  return path.resolve(process.cwd(), "../junior-github/migrations");
}

function githubMigrationFiles(): string[] {
  return readdirSync(githubMigrationsDir())
    .filter((folder) => /^\d{14}_/.test(folder))
    .sort();
}

async function migrateGithubSchema(
  fixture: Awaited<ReturnType<typeof createEmptyJuniorSqlFixture>>,
) {
  await migratePluginSchemas(fixture.sql, [
    {
      dir: githubMigrationsDir(),
      pluginName: "github",
    },
  ]);
}

async function recordPrivateThread(args: {
  channelId: string;
  threadId: string;
  email: string;
  nowMs: number;
  userId: string;
}) {
  const threads = testApp().stores.threads;
  await threads.recordActivity({
    actor: {
      email: args.email,
      platform: "slack",
      slackUserId: args.userId,
      teamId: "T123",
    },
    threadId: args.threadId,
    destination: {
      channelId: args.channelId,
      platform: "slack",
      teamId: "T123",
    },
    nowMs: args.nowMs,
    source: "slack",
    visibility: "private",
  });
  const [user, conversation] = await Promise.all([
    resolveViewerUser(testApp(), args.email),
    threads.get({ threadId: args.threadId }),
  ]);
  if (!user || !conversation?.location) {
    throw new Error("Test Thread did not resolve its User and Location");
  }
  return { locationId: conversation.location.id, user };
}

function memoryToolsFor(args: {
  channelId: string;
  threadId: string;
  locationId: string;
  userId: string;
}) {
  const actor = {
    platform: "slack" as const,
    teamId: "T123",
    userId: args.userId,
  };
  return getPluginTools({
    app: testApp(),
    turnTools: rootTurnTools,
    actor,
    threadId: args.threadId,
    destination: {
      channelId: args.channelId,
      platform: "slack",
      teamId: "T123",
    },
    egress: {
      async fetch() {
        return new Response("ok");
      },
    },
    locationId: args.locationId,
    resolveActorIdentity: () => readActorIdentity(testApp(), actor),
    source: createSlackSource({
      channelId: args.channelId,
      messageTs: "1718800099.000000",
      teamId: "T123",
      visibility: "private",
    }),
    userText: "what should I remember?",
    workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
  });
}

describe("packaged plugin migrations", { timeout: 15_000 }, () => {
  it("adopts exact legacy migration hashes without replaying them", async () => {
    const fixture = await createEmptyJuniorSqlFixture();
    const migrations = readMigrationFiles({
      migrationsFolder: githubMigrationsDir(),
    });
    const migrationFiles = githubMigrationFiles();
    expect(migrationFiles).toHaveLength(migrations.length);

    try {
      await migrateSchema(fixture.sql);
      await migrateGithubSchema(fixture);
      const [migrationTable] = await fixture.sql.query<{ tablename: string }>(`
SELECT tablename
FROM pg_tables
WHERE schemaname = 'drizzle'
  AND tablename LIKE '__drizzle_github_%'
`);
      expect(migrationTable).toBeDefined();
      await fixture.sql.execute(
        `DROP TABLE drizzle.${migrationTable!.tablename}`,
      );
      await fixture.sql.execute(`
CREATE TABLE junior_schema_migrations (
  id TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
)
`);
      for (const [index, migration] of migrations.entries()) {
        await fixture.sql.execute(
          `INSERT INTO junior_schema_migrations (id, checksum) VALUES ($1, $2)`,
          [`plugin:github/${migrationFiles[index]}`, migration.hash],
        );
      }

      await expect(
        migratePluginSchemas(fixture.sql, [
          {
            dir: githubMigrationsDir(),
            pluginName: "github",
          },
        ]),
      ).resolves.toEqual({
        existing: migrations.length,
        migrated: 0,
        scanned: migrations.length,
      });
    } finally {
      await fixture.close();
    }
  });

  it("does not adopt an unknown legacy checksum", async () => {
    const fixture = await createEmptyJuniorSqlFixture();
    const migrationCount = readMigrationFiles({
      migrationsFolder: githubMigrationsDir(),
    }).length;
    const [baselineFile] = githubMigrationFiles();
    expect(baselineFile).toBeDefined();

    try {
      await migrateSchema(fixture.sql);
      await fixture.sql.execute(`
CREATE TABLE junior_schema_migrations (
  id TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
)
`);
      await fixture.sql.execute(
        `INSERT INTO junior_schema_migrations (id, checksum) VALUES ($1, $2)`,
        [`plugin:github/${baselineFile}`, "unknown-github-checksum"],
      );

      await expect(
        migratePluginSchemas(fixture.sql, [
          {
            dir: githubMigrationsDir(),
            pluginName: "github",
          },
        ]),
      ).resolves.toEqual({
        existing: 0,
        migrated: migrationCount,
        scanned: migrationCount,
      });
    } finally {
      await fixture.close();
    }
  });

  it("applies packaged migrations through plugin discovery", async () => {
    const fixture = await createEmptyJuniorSqlFixture();

    try {
      await migrateSchema(fixture.sql);
      const migrationCount = readMigrationFiles({
        migrationsFolder: githubMigrationsDir(),
      }).length;
      await expect(
        migratePluginsToSql({
          paths: testApp().paths,
          pluginSet: defineJuniorPlugins([githubPlugin()]),
          sqlExecutor: fixture.sql,
        }),
      ).resolves.toEqual({
        existing: 0,
        migrated: migrationCount,
        scanned: migrationCount,
      });

      await expect(
        fixture.sql.query<{ table_name: string }>(
          `
SELECT table_name
FROM information_schema.tables
WHERE table_name = 'junior_github_pull_requests'
`,
        ),
      ).resolves.toEqual([{ table_name: "junior_github_pull_requests" }]);
    } finally {
      await fixture.close();
    }
  });

  it("reports core and nonempty plugin migration journals", async () => {
    const fixture = await createEmptyJuniorPostgresFixture();
    const env = {
      DATABASE_URL: fixture.connectionString,
      JUNIOR_ENCRYPTION_KEY_ID: process.env["JUNIOR_ENCRYPTION_KEY_ID"],
      JUNIOR_ENCRYPTION_KEYS: process.env["JUNIOR_ENCRYPTION_KEYS"],
    };

    try {
      const coreMigrationCount = readMigrationFiles({
        migrationsFolder: path.resolve(process.cwd(), "migrations"),
      }).length;
      const githubMigrationCount = readMigrationFiles({
        migrationsFolder: githubMigrationsDir(),
      }).length;
      const totalMigrationCount = coreMigrationCount + githubMigrationCount;
      const lines: string[] = [];
      const io = {
        info: (line: string) => {
          if (!line.startsWith("    ")) lines.push(line);
        },
      };
      const pluginSet = defineJuniorPlugins([
        githubPlugin(),
        defineJuniorPlugin({
          manifest: {
            description: "Plugin without SQL migrations",
            displayName: "Empty",
            name: "empty",
          },
        }),
      ]);
      await fixture.sql.query("ALTER ROLE CURRENT_USER RESET jit_above_cost");
      await fixture.sql.query(
        "ALTER ROLE CURRENT_USER RESET statement_timeout",
      );
      const roleInDatabase = `ALTER ROLE CURRENT_USER IN DATABASE "${fixture.databaseName}"`;
      const admin = createPostgresJuniorSqlExecutor({
        connectionString: fixture.connectionString,
        statementTimeoutMs: 60_000,
      });
      await admin.query(`${roleInDatabase} SET statement_timeout = 10`);
      try {
        await runUpgrade(io, { env, pluginSet });
      } finally {
        await admin.query(`${roleInDatabase} RESET statement_timeout`);
        await admin.close();
      }
      expect(lines).toEqual([
        "Checking database migrations...",
        `  junior: applied ${coreMigrationCount} migrations (${coreMigrationCount} total)`,
        `  junior-github: applied ${githubMigrationCount} migrations (${githubMigrationCount} total)`,
        `Applied ${totalMigrationCount} migrations (${totalMigrationCount} total).`,
        "Set jit_above_cost to 10000000 for the app's role.",
        "Set statement_timeout to 30000ms for the app's role.",
      ]);
      const [roleSetting] = await fixture.sql.query<{ setconfig: string[] }>(`
SELECT setconfig
FROM pg_db_role_setting
WHERE setdatabase = 0
  AND setrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
`);
      expect(roleSetting?.setconfig).toEqual(
        expect.arrayContaining([
          "jit_above_cost=10000000",
          "statement_timeout=30000",
        ]),
      );
      const [heads] = await fixture.sql.query<{ definition: string }>(
        "SELECT pg_get_viewdef('junior_inbox_item_heads') AS definition",
      );
      expect(heads?.definition).toContain("'github:pull_request'");

      lines.length = 0;
      await runUpgrade(io, { env, pluginSet });
      expect(lines).toEqual([
        "Checking database migrations...",
        `  junior: up to date (${coreMigrationCount} migrations)`,
        `  junior-github: up to date (${githubMigrationCount} migrations)`,
        `Database is up to date (${totalMigrationCount} migrations).`,
      ]);

      await fixture.sql.query(
        "ALTER ROLE CURRENT_USER SET jit_above_cost = 20000000",
      );
      lines.length = 0;
      await runUpgrade(io, { env, pluginSet });
      expect(lines.at(-1)).toBe(
        "Set jit_above_cost to 10000000 for the app's role.",
      );

      lines.length = 0;
      await runUpgrade(io, {
        env: { ...env, JUNIOR_SQL_STATEMENT_TIMEOUT_MS: "0" },
        pluginSet,
      });
      expect(lines.at(-1)).toBe("Reset statement_timeout for the app's role.");
    } finally {
      await fixture.sql.query("ALTER ROLE CURRENT_USER RESET jit_above_cost");
      await fixture.sql.query(
        "ALTER ROLE CURRENT_USER RESET statement_timeout",
      );
      await fixture.close();
    }
  });
});

describe("memory host wiring", () => {
  it("reads only public memory in every Conversation", async () => {
    const sql = testApp().sql;
    const db = sql.db() as MemoryDb;
    const viewerThreadId = "slack:D123:1718800001.000000";
    const viewer = await recordPrivateThread({
      channelId: "D123",
      threadId: viewerThreadId,
      email: "memory-viewer@example.com",
      nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
      userId: "U123",
    });
    const publicMemory = await createMemoryStore(db, {
      threadId: "slack:C123:1718800000.000000",
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      source: createSlackSource({
        teamId: "T123",
        channelId: "C123",
        messageTs: "1718800000.000000",
        visibility: "public",
      }),
    }).createThreadMemory({
      content: "Public runbooks live in Notion.",
      idempotencyKey: "component-public-memory",
      kind: "knowledge",
    });
    const privateMemoryId = "legacy-private-memory";
    await sql.query(
      `INSERT INTO junior_memory_memories (
        id, scope, scope_key, type, subject_type, subject_key, content,
        source_platform, source_key, observed_at_ms, created_at_ms
      ) VALUES ($1, 'private', $2, 'preference', 'user', $2, $3, 'slack', $4, $5, $5)`,
      [
        privateMemoryId,
        viewer.user.id,
        "Prefers terse status updates in this DM.",
        "slack:T123:D123:1718800001.000000",
        Date.parse("2026-08-21T12:00:00.000Z"),
      ],
    );

    const viewerPage = await readPluginUserPage(testApp(), {
      email: "memory-viewer@example.com",
      pageId: "memories",
      pluginName: "memory",
      query: { limit: 25 },
    });
    expect(viewerPage?.records.map((record) => record.id)).toEqual([
      publicMemory.memory.id,
    ]);

    await expect(
      memoryToolsFor({
        channelId: "D999",
        threadId: "slack:D999:1718800099.000000",
        locationId: "other-location",
        userId: "U123",
      })["memory_listMemories"]!.execute!({}, {}),
    ).resolves.toEqual({
      memories: [expect.objectContaining({ id: publicMemory.memory.id })],
      target: "listMemories",
    });

    const webActor = webActorFromUser({
      email: "memory-viewer@example.com",
      id: viewer.user.id,
    });
    const webThreadId = createThreadId({
      actorEmail: "memory-viewer@example.com",
      idempotencyKey: "web-memory",
    });
    await recordWebThreadActivity(testApp(), {
      actor: webActor,
      threadId: webThreadId,
      threadStore: testApp().stores.threads,
      nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
      rootVisibility: "private",
    });
    await expect(readActorIdentity(testApp(), webActor)).resolves.toMatchObject(
      {
        identity: {
          provider: "junior",
          providerSubjectId: "memory-viewer@example.com",
        },
        user: { id: viewer.user.id },
      },
    );
    const webTools = getPluginTools({
      app: testApp(),
      turnTools: rootTurnTools,
      actor: webActor,
      threadId: webThreadId,
      destination: { platform: "local", threadId: webThreadId },
      egress: {
        async fetch() {
          return new Response("ok");
        },
      },
      resolveActorIdentity: () => readActorIdentity(testApp(), webActor),
      source: createWebSource(webThreadId, "private"),
      userText: "what do you remember about me?",
      workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
    });
    await expect(
      webTools["memory_listMemories"]!.execute!({}, {}),
    ).resolves.toMatchObject({
      memories: [expect.objectContaining({ id: publicMemory.memory.id })],
    });
  }, 15_000);
});
