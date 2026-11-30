import { getAppContext } from "@/app/context";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import path from "node:path";
import { readdirSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { createMemoryStore, type MemoryDb } from "@/chat/memory/store";
import { defineJuniorPlugins } from "@/plugins";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { migratePluginSchemas } from "@/chat/plugins/migrations";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readConversationAuxiliaryCostsFromSql } from "@/api/conversations/auxiliary-costs";
import { closeDb } from "@/chat/db";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createSqlStore } from "@/chat/conversations/sql/store";
import {
  createConversationId,
  recordWebConversationActivity,
  webActorFromUser,
} from "@/chat/conversations/web-input";
import { readActorIdentity, resolveViewerUser } from "@/chat/plugins/viewer";
import { readPluginUserPage } from "@/chat/plugins/user-pages";
import { migratePluginsToSql } from "@/cli/upgrade/migrations/plugin-sql";
import { runUpgrade } from "@/cli/upgrade";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import { createPiAgentTools } from "@/chat/tool-support/pi-tool-adapter";
import { createEmptyJuniorSqlFixture, useDatabase } from "../fixtures/sql";
import {
  createEventSource,
  createSlackSource,
  createWebSource,
  defineJuniorPlugin,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";
import { useAppContext } from "../fixtures/app-context";

useDatabase();

useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const NEON = vi.hoisted(() => ({
  sql: undefined as
    | Awaited<ReturnType<typeof createEmptyJuniorSqlFixture>>["sql"]
    | undefined,
  originalDatabaseUrl: process.env["DATABASE_URL"],
}));

vi.hoisted(() => {
  process.env["DATABASE_URL"] = "postgres://configured.example.test/neon";
});

vi.mock("@/db/executor", () => ({
  createJuniorSqlExecutor: vi.fn(() => {
    if (!NEON.sql) {
      throw new Error("Missing test SQL executor");
    }
    return {
      db: NEON.sql.db.bind(NEON.sql),
      execute: NEON.sql.execute.bind(NEON.sql),
      query: NEON.sql.query.bind(NEON.sql),
      migrate: NEON.sql.migrate.bind(NEON.sql),
      transaction: NEON.sql.transaction.bind(NEON.sql),
      withLock: NEON.sql.withLock.bind(NEON.sql),
      withMigrationLock: NEON.sql.withMigrationLock.bind(NEON.sql),
      close: async () => {},
    };
  }),
}));

vi.mock("@/chat/pi/client", () => ({
  completeObject: vi.fn(async () => ({
    object: {
      canonicalFact: "Prefers terse status updates.",
      decision: "store",
      expiresAtMs: null,
      kind: "preference",
      reason: null,
    },
  })),
  embedTexts: vi.fn(async ({ texts }: { texts: string[] }) => ({
    costUsd: 0.0001,
    dimensions: 1,
    model: "test-embedding-model",
    provider: "test-provider",
    vectors: texts.map(() => [1]),
  })),
  GEN_AI_PROVIDER_NAME: "test-provider",
}));

vi.mock("@/chat/pi/gateway-models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/chat/pi/gateway-models")>()),
  resolveGatewayModel: vi.fn((modelId: string) => modelId),
}));

afterEach(async () => {
  await closeDb();
  NEON.sql = undefined;
});

afterAll(() => {
  if (NEON.originalDatabaseUrl === undefined) {
    delete process.env["DATABASE_URL"];
  } else {
    process.env["DATABASE_URL"] = NEON.originalDatabaseUrl;
  }
});

// A packaged plugin with SQL migrations. Its migrations need the core schema.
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

async function recordPrivateConversation(
  fixture: Awaited<ReturnType<typeof createEmptyJuniorSqlFixture>>,
  args: {
    channelId: string;
    conversationId: string;
    email: string;
    nowMs: number;
    userId: string;
  },
) {
  const conversations = createSqlStore(fixture.sql, getAppContext().state);
  await conversations.recordActivity({
    actor: {
      email: args.email,
      platform: "slack",
      slackUserId: args.userId,
      teamId: "T123",
    },
    conversationId: args.conversationId,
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
    resolveViewerUser(getAppContext(), args.email),
    conversations.get({ conversationId: args.conversationId }),
  ]);
  if (!user || !conversation?.location) {
    throw new Error("Test Conversation did not resolve its User and Location");
  }
  return { locationId: conversation.location.id, user };
}

function memoryToolsFor(args: {
  channelId: string;
  conversationId: string;
  locationId: string;
  userId: string;
}) {
  const actor = {
    platform: "slack" as const,
    teamId: "T123",
    userId: args.userId,
  };
  return getPluginTools({
    app: getAppContext(),
    turnTools: rootTurnTools,
    actor,
    conversationId: args.conversationId,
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
    resolveActorIdentity: () => readActorIdentity(getAppContext(), actor),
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

describe("packaged plugin migrations", () => {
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
    NEON.sql = fixture.sql;

    try {
      await migrateSchema(fixture.sql);
      const migrationCount = readMigrationFiles({
        migrationsFolder: githubMigrationsDir(),
      }).length;
      await expect(
        migratePluginsToSql({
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
  }, 15_000);

  it("reports core and nonempty plugin migration journals", async () => {
    const fixture = await createEmptyJuniorSqlFixture();
    NEON.sql = fixture.sql;

    try {
      const coreMigrationCount = readMigrationFiles({
        migrationsFolder: path.resolve(process.cwd(), "migrations"),
      }).length;
      const githubMigrationCount = readMigrationFiles({
        migrationsFolder: githubMigrationsDir(),
      }).length;
      const totalMigrationCount = coreMigrationCount + githubMigrationCount;
      const lines: string[] = [];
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

      await runUpgrade({ info: (line) => lines.push(line) }, { pluginSet });
      expect(lines).toEqual([
        "Checking database migrations...",
        `  junior: applied ${coreMigrationCount} migrations (${coreMigrationCount} total)`,
        `  junior-github: applied ${githubMigrationCount} migrations (${githubMigrationCount} total)`,
        `Applied ${totalMigrationCount} migrations (${totalMigrationCount} total).`,
        "Set jit_above_cost to 10000000 for the app's role.",
      ]);
      const [roleSetting] = await fixture.sql.query<{ setconfig: string[] }>(`
SELECT setconfig
FROM pg_db_role_setting
WHERE setdatabase = 0
  AND setrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
`);
      expect(roleSetting?.setconfig).toContain("jit_above_cost=10000000");

      lines.length = 0;
      await runUpgrade({ info: (line) => lines.push(line) }, { pluginSet });
      expect(lines).toEqual([
        "Checking database migrations...",
        `  junior: up to date (${coreMigrationCount} migrations)`,
        `  junior-github: up to date (${githubMigrationCount} migrations)`,
        `Database is up to date (${totalMigrationCount} migrations).`,
      ]);

      // A higher role default comes back down to the constant.
      await fixture.sql.query(
        "ALTER ROLE CURRENT_USER SET jit_above_cost = 20000000",
      );
      lines.length = 0;
      await runUpgrade({ info: (line) => lines.push(line) }, { pluginSet });
      expect(lines.at(-1)).toBe(
        "Set jit_above_cost to 10000000 for the app's role.",
      );
    } finally {
      await fixture.sql.query("ALTER ROLE CURRENT_USER RESET jit_above_cost");
      await fixture.close();
    }
  }, 15_000);
});

describe("memory host wiring", () => {
  it("reads only public memory in every Conversation", async () => {
    const fixture = await createEmptyJuniorSqlFixture();
    NEON.sql = fixture.sql;

    try {
      await migrateSchema(fixture.sql);
      const db = fixture.sql.db() as MemoryDb;
      const viewerConversationId = "slack:D123:1718800001.000000";
      const viewer = await recordPrivateConversation(fixture, {
        channelId: "D123",
        conversationId: viewerConversationId,
        email: "memory-viewer@example.com",
        nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
        userId: "U123",
      });
      const publicMemory = await createMemoryStore(db, {
        conversationId: "slack:C123:1718800000.000000",
        actor: { platform: "slack", teamId: "T123", userId: "U123" },
        source: createSlackSource({
          teamId: "T123",
          channelId: "C123",
          messageTs: "1718800000.000000",
          visibility: "public",
        }),
      }).createConversationMemory({
        content: "Public runbooks live in Notion.",
        idempotencyKey: "component-public-memory",
        kind: "knowledge",
      });
      // Memory wrote private rows before it became public only. Reads skip
      // them, also for the User who owns them.
      const privateMemoryId = "legacy-private-memory";
      await fixture.sql.query(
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

      const viewerPage = await readPluginUserPage(getAppContext(), {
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
          conversationId: "slack:D999:1718800099.000000",
          locationId: "other-location",
          userId: "U123",
        })["memory_listMemories"]!.execute!({}, {}),
      ).resolves.toEqual({
        memories: [expect.objectContaining({ id: publicMemory.memory.id })],
        target: "listMemories",
      });

      // The same User on the dashboard resolves through the web identity.
      const webActor = webActorFromUser({
        email: "memory-viewer@example.com",
        id: viewer.user.id,
      });
      const webConversationId = createConversationId({
        actorEmail: "memory-viewer@example.com",
        idempotencyKey: "web-memory",
      });
      await recordWebConversationActivity(getAppContext(), {
        actor: webActor,
        conversationId: webConversationId,
        conversationStore: createSqlStore(fixture.sql, getAppContext().state),
        nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
        rootVisibility: "private",
      });
      await expect(
        readActorIdentity(getAppContext(), webActor),
      ).resolves.toMatchObject({
        identity: {
          provider: "junior",
          providerSubjectId: "memory-viewer@example.com",
        },
        user: { id: viewer.user.id },
      });
      const webTools = getPluginTools({
        app: getAppContext(),
        turnTools: rootTurnTools,
        actor: webActor,
        conversationId: webConversationId,
        destination: { platform: "local", conversationId: webConversationId },
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        resolveActorIdentity: () =>
          readActorIdentity(getAppContext(), webActor),
        source: createWebSource(webConversationId, "private"),
        userText: "what do you remember about me?",
        workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
      });
      await expect(
        webTools["memory_listMemories"]!.execute!({}, {}),
      ).resolves.toMatchObject({
        memories: [expect.objectContaining({ id: publicMemory.memory.id })],
      });
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("registers memory tools with runtime-provided plugin DB access", async () => {
    const fixture = await createEmptyJuniorSqlFixture();
    NEON.sql = fixture.sql;

    try {
      await migrateSchema(fixture.sql);
      const conversationId = "slack:C123:1718800000.000000";
      const actor = {
        platform: "slack" as const,
        teamId: "T123",
        userId: "U123",
      };
      const source = createSlackSource({
        teamId: "T123",
        channelId: "C123",
        messageTs: "1718800000.000000",
        threadTs: "1718800000.000000",

        visibility: "public",
      });
      const userContext = await recordPrivateConversation(fixture, {
        channelId: "C123",
        conversationId,
        email: "tool-viewer@example.com",
        nowMs: Date.parse("2026-08-21T12:00:00.000Z"),
        userId: actor.userId,
      });
      const store = createMemoryStore(fixture.sql.db() as MemoryDb, {
        conversationId,
        locationId: userContext.locationId,
        actor,
        source,
        userId: userContext.user.id,
      });
      await store.createMemory({
        content: "I prefer host-wired personal recall.",
        idempotencyKey: "component-memory-personal",
        kind: "preference",
      });
      await store.createConversationMemory({
        content: "This thread tracks host-wired memory context.",
        idempotencyKey: "component-memory-conversation",
        kind: "knowledge",
      });

      const turnContext = {
        conversationId,
        locationId: userContext.locationId,
        destination: {
          platform: "slack" as const,
          teamId: "T123",
          channelId: "C123",
        },
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        actor,
        resolveActorIdentity: () => readActorIdentity(getAppContext(), actor),
        workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
        userText: "remember memory plugin facts",
        turnTools: rootTurnTools,
      };
      const tools = getPluginTools({
        app: getAppContext(),
        ...turnContext,
        source,
      });

      expect(tools).toHaveProperty("memory_createMemory");
      await expect(
        tools["memory_listMemories"]!.execute!({}, {}),
      ).resolves.toMatchObject({
        memories: [
          expect.objectContaining({
            content: "This thread tracks host-wired memory context.",
          }),
          expect.objectContaining({
            content: "I prefer host-wired personal recall.",
          }),
        ],
      });
      await expect(
        tools["memory_searchMemories"]!.execute!(
          { query: "personal recall" },
          {},
        ),
      ).resolves.toMatchObject({
        memories: [
          expect.objectContaining({
            content: "I prefer host-wired personal recall.",
          }),
        ],
      });
      // Junior records the query embedding cost. Memory does not report it.
      await expect(
        readConversationAuxiliaryCostsFromSql(
          getAppContext(),
          getAppContext().sql.db(),
          [conversationId],
        ),
      ).resolves.toEqual(
        new Map([
          [
            conversationId,
            {
              total: {
                costUsd: 0.0001,
                operations: [
                  {
                    costUsd: 0.0001,
                    events: 1,
                    name: "tool_model_called",
                    namespace: "memory",
                  },
                ],
              },
            },
          ],
        ]),
      );
      await expect(
        tools["memory_createMemory"]!.execute!(
          {
            content: "I prefer terse status updates.",
            scope: "public",
          },
          { toolCallId: "tool-create-personal" },
        ),
      ).rejects.toThrow(PluginToolInputError);

      // An event Turn in the same Conversation has no Source visibility. It
      // gets the same tool list, so the cached prompt stays valid, but it
      // cannot write memory.
      const eventTools = getPluginTools({
        app: getAppContext(),
        ...turnContext,
        source: createEventSource({
          eventKey: "event-1",
          eventType: "issue.created",
          identifier: "getsentry/junior",
          namespace: "github",
        }),
      });
      const agentToolsFor = (registry: typeof tools) =>
        createPiAgentTools(
          getAppContext(),
          registry,
          new SkillSandbox([], []),
          {
            spanContext: {},
            searchToolsRerank: {
              cost: { owner: "none" },
              modelId: "test-fast-model",
            },
            codeMode: {
              maxToolCallsPerTurn:
                getAppContext().config.bot.maxToolCallsPerTurn,
              countToolCall: () => 1,
            },
          },
        );
      const modelView = (agentTools: ReturnType<typeof agentToolsFor>) =>
        JSON.stringify(
          agentTools.map(({ name, description, parameters }) => ({
            name,
            description,
            parameters,
          })),
        );
      const eventAgentTools = agentToolsFor(eventTools);
      expect(modelView(eventAgentTools)).toBe(modelView(agentToolsFor(tools)));
      const executeTool = eventAgentTools.find(
        (candidate) => candidate.name === "executeTool",
      );
      await expect(
        executeTool!.execute("event-create-memory", {
          tool_name: "memory_createMemory",
          arguments: { content: "I prefer event-written memory." },
        }),
      ).rejects.toThrow(
        "memory_createMemory is disabled in this Turn. Only a person's message in a public Conversation can write memory.",
      );
      await expect(
        eventTools["memory_listMemories"]!.execute!({}, {}),
      ).resolves.toMatchObject({ memories: { length: 2 } });
    } finally {
      await fixture.close();
    }
  }, 15_000);
});
