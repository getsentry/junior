import { createThreadWorkQueueTestAdapter } from "../fixtures/thread-work";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import {
  threadEventDataSchema,
  threadEventSchema,
  newThreadEventSchema,
} from "@/threads/history";
import { purgeThread } from "@/threads/retention";
import {
  hydrateThreadMessages,
  persistThreadMessageWindow,
} from "@/threads/messages";
import { coerceThreadState } from "@/chat/state/thread";
import { migrateSchema } from "@/threads/sql/migrations";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import {
  buildJuniorSqlThread,
  createConfiguredJuniorSqlFixture,
  createEmptyJuniorSqlFixture,
  type LocalJuniorSqlFixture,
  useDatabase,
} from "../fixtures/sql";
import {
  loadConnectedMcpProviders,
  loadThreadSkillNames,
  openThreadProjection,
  recordAuthorizationCompleted,
  recordAuthorizationRequested,
  recordMcpProviderConnected,
  recordSkillLoaded,
  recordToolExecutionStarted,
} from "@/threads/projection";
import { ThreadTurnLifecycleService } from "@/threads/turn-lifecycle";
import { trimThreadMessages } from "@/chat/services/thread-memory";
import { projectThreadMessages } from "@/threads/message-projection";
import { recordToolStart } from "@/turn-steps/tool-hooks";
import { useAppContext } from "../fixtures/app-context";

useDatabase();

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1718123456.000000";
const CHILD_THREAD_ID = "advisor:child-1";
const coreMigrationCount = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL("../../migrations", import.meta.url)),
}).length;

it("reads compaction and stored handoff history replacements", () => {
  expect(
    threadEventDataSchema.safeParse({
      type: "compaction",
      modelId: "openai/gpt-5.4",
      replacementHistory: [],
    }).success,
  ).toBe(true);
  expect(
    threadEventDataSchema.safeParse({
      type: "handoff",
      modelProfile: "handoff",
      modelId: "openai/gpt-5.6-sol",
      replacementHistory: [],
    }).success,
  ).toBe(true);
  expect(
    threadEventDataSchema.safeParse({
      type: "handoff",
      modelProfile: "handoff",
      modelId: "openai/gpt-5.6-sol",
      triggeringToolCallId: "handoff-call-1",
      replacementHistory: [],
    }).success,
  ).toBe(true);
  for (const invalid of [
    { type: "context_epoch_started", reason: "initial" },
    { type: "compaction", replacementHistory: [] },
    {
      type: "handoff",
      modelProfile: "handoff",
      replacementHistory: [],
    },
  ]) {
    expect(threadEventDataSchema.safeParse(invalid).success).toBe(false);
  }
});

it("rejects unknown fields and legacy agent-step writes", () => {
  expect(
    threadEventDataSchema.safeParse({
      type: "message",
      messageId: "m1",
      role: "user",
      text: "hello",
      unknown: true,
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "message_metadata_updated",
      messageId: "m1",
      meta: { imagesHydrated: true },
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "mcp_provider_connected",
      provider: "github",
      unknown: true,
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "tool_execution_started",
      toolCallId: "tool-call-1",
      toolName: "search",
      args: { token: "must-not-be-persisted" },
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "messages_summarized",
      historyFromSeq: 0,
      compactions: [
        {
          coveredMessageCount: 1,
          createdAtMs: 1_000,
          id: "compaction-1",
          summary: "Earlier context",
          unknown: true,
        },
      ],
    }).success,
  ).toBe(false);
  expect(
    newThreadEventSchema.safeParse({
      data: {
        type: "agent_step",
        message: { role: "", providerOwnedField: true },
      },
      createdAtMs: 1,
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "user_message",
      content: [{ type: "provider_owned", value: true }],
      timestamp: 1,
      provenance: { authority: "context" },
    }).success,
  ).toBe(true);
});

it("validates strict privacy-safe turn lifecycle event shapes", () => {
  expect(
    threadEventDataSchema.safeParse({
      type: "turn_started",
      turnId: "turn-1",
      inputMessageIds: ["message-1"],
      surface: "internal",
    }).success,
  ).toBe(true);
  expect(
    threadEventDataSchema.safeParse({
      type: "turn_completed",
      turnId: "turn-1",
      outcome: "no_reply",
    }).success,
  ).toBe(true);
  expect(
    threadEventDataSchema.safeParse({
      type: "turn_failed",
      turnId: "turn-1",
      failureCode: "model_execution_failed",
      eventId: "0123456789abcdef0123456789abcdef",
    }).success,
  ).toBe(true);
  expect(
    threadEventDataSchema.safeParse({
      type: "turn_started",
      turnId: "turn-1",
      inputMessageIds: ["message-1", "message-1"],
      surface: "internal",
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "turn_failed",
      turnId: "turn-1",
      failureCode: "model_execution_failed",
      eventId: "https://errors.invalid/raw-error-sentinel",
    }).success,
  ).toBe(false);
  expect(
    threadEventDataSchema.safeParse({
      type: "turn_failed",
      turnId: "turn-1",
      failureCode: "provider_error: raw-error-sentinel",
      providerError: { message: "raw-error-sentinel" },
    }).success,
  ).toBe(false);
});

it("rejects unsupported conversation event schema versions", () => {
  expect(
    threadEventSchema.safeParse({
      schemaVersion: 2,
      seq: 0,
      historyVersion: 0,
      createdAtMs: 1_000,
      data: {
        type: "mcp_provider_connected",
        provider: "github",
        credentialSubjectId: "U123",
      },
    }).success,
  ).toBe(false);
});

it("rejects history replacements through the ordinary append boundary", async () => {
  await expect(
    testApp().stores.events.append("local:test:invalid-marker-append", [
      {
        data: {
          type: "context_epoch_started",
          reason: "compaction",
        },
        createdAtMs: 1,
      } as never,
    ]),
  ).rejects.toThrow("Invalid input");
});

it("rejects new turn route writes from the retired Turn router", async () => {
  await expect(
    testApp().stores.events.append("local:test:invalid-turn-route", [
      {
        data: {
          type: "turn_routed",
          turnId: "turn-1",
          modelId: "test-model",
          reasoningLevel: "high",
          source: "router",
        },
        createdAtMs: 1,
      } as never,
    ]),
  ).rejects.toThrow("Invalid input");
});

it("rejects new handoff writes through the replacement boundary", async () => {
  const conversationId = "local:test:invalid-marker-start";
  await expect(
    testApp().stores.events.replaceHistory(conversationId, {
      createdAtMs: 1,
      data: {
        type: "handoff",
        modelProfile: "handoff",
        modelId: "openai/gpt-5.6-sol",
        replacementHistory: [],
      },
    } as never),
  ).rejects.toThrow("Invalid input");
  await expect(
    testApp().stores.events.loadHistory(conversationId),
  ).resolves.toEqual([]);
});

it("keeps actor-owned MCP connections, authorizations, and loaded skills once across history replacement", async () => {
  const conversationId = "local:test:host-fact-before-model";
  const authorization = {
    conversationId,
    kind: "mcp" as const,
    provider: "linear",
    actorId: "UALICE",
    authorizationId: "auth-1",
  };
  const legacyAuthorization = { ...authorization, authorizationId: "auth-0" };
  const recordHostFacts = async () => {
    await recordMcpProviderConnected(testApp(), {
      conversationId,
      provider: "linear",
      credentialSubjectId: "UALICE",
    });
    await recordAuthorizationRequested(testApp(), {
      ...authorization,
      delivery: "private_link_sent",
    });
    await recordAuthorizationCompleted(testApp(), authorization);
    await recordAuthorizationCompleted(testApp(), legacyAuthorization);
    await recordSkillLoaded(testApp(), {
      conversationId,
      skillName: "release",
    });
  };
  // A row written before host facts had idempotency keys.
  await testApp().stores.events.append(conversationId, [
    {
      createdAtMs: 1,
      data: {
        type: "authorization_completed",
        kind: legacyAuthorization.kind,
        provider: legacyAuthorization.provider,
        actorId: legacyAuthorization.actorId,
        authorizationId: legacyAuthorization.authorizationId,
      },
    },
  ]);
  await recordHostFacts();
  await testApp().stores.events.replaceHistory(conversationId, {
    createdAtMs: 2,
    data: {
      type: "compaction",
      modelId: "test-model",
      replacementHistory: [],
    },
  });
  // A retried callback or resumed Turn records the same facts again.
  await recordHostFacts();

  await expect(
    openThreadProjection(testApp(), {
      conversationId,
    }),
  ).resolves.toMatchObject({
    messages: [],
    replacementSeq: 5,
  });
  await expect(
    testApp().stores.events.loadHistory(conversationId),
  ).resolves.toHaveLength(6);
  await expect(
    loadConnectedMcpProviders(testApp(), {
      conversationId,
      credentialSubjectId: "UALICE",
    }),
  ).resolves.toEqual(["linear"]);
  await expect(
    loadConnectedMcpProviders(testApp(), {
      conversationId,
      credentialSubjectId: "UBOB",
    }),
  ).resolves.toEqual([]);
  await expect(
    loadThreadSkillNames(testApp(), conversationId),
  ).resolves.toEqual(["release"]);
});

async function seedThread(
  fixture: LocalJuniorSqlFixture,
  conversationId: string,
  parentConversationId?: string,
): Promise<void> {
  await fixture.sql
    .db()
    .insert(juniorThreads)
    .values(
      buildJuniorSqlThread({
        conversationId,
        ...(parentConversationId
          ? { parentConversationId, rootConversationId: parentConversationId }
          : undefined),
      }),
    );
}

function userMessage(text: string) {
  return {
    role: "user" as const,
    content: [{ type: "text" as const, text }],
    timestamp: 0,
  };
}

function userMessageEvent(
  text: string,
  authority: "instruction" | "context" = "context",
  actor?: { platform: "slack" | "local" | "web" | "system"; name?: string },
) {
  const { content, timestamp } = userMessage(text);
  return {
    type: "user_message" as const,
    content,
    timestamp,
    provenance: {
      authority,
      ...(actor
        ? {
            actor:
              actor.platform === "system"
                ? { platform: "system" as const, name: actor.name ?? "system" }
                : actor.platform === "slack"
                  ? {
                      platform: "slack" as const,
                      teamId: "T123",
                      userId: "U123",
                    }
                  : {
                      platform: actor.platform,
                      userId: "user-1",
                    },
          }
        : undefined),
    },
  };
}

it("writes main's tool start each time, and a core Turn's once per call", async () => {
  const conversationId = "local:test:tool-start-once";
  const call = { id: "call-1", name: "systemTime" };
  const mainStart = () =>
    recordToolExecutionStarted(testApp(), {
      conversationId,
      idempotencyKey: undefined,
      toolCallId: call.id,
      toolName: call.name,
    });
  const coreStart = (turnId: string) =>
    recordToolStart(testApp(), { conversationId, turnId }, call);
  await mainStart();
  await mainStart();
  // A retried core step records its calls again.
  await coreStart("turn-a");
  await coreStart("turn-a");
  await coreStart("turn-b");

  const events = await testApp().stores.events.loadHistory(conversationId);
  expect(
    events
      .filter((event) => event.data.type === "tool_execution_started")
      .map((event) => event.idempotencyKey ?? null),
  ).toEqual([
    null,
    null,
    "tool_execution_started:turn-a:call-1",
    "tool_execution_started:turn-b:call-1",
  ]);
});

describe("SQL conversation storage", () => {
  it("applies Drizzle migrations idempotently", async () => {
    const fixture = await createEmptyJuniorSqlFixture();

    try {
      await migrateSchema(fixture.sql);
      await migrateSchema(fixture.sql);

      const [applied] = await fixture.sql.query<{ count: number }>(
        "SELECT count(*)::integer AS count FROM drizzle.__drizzle_junior_core",
      );
      expect(applied?.count).toBe(coreMigrationCount);
    } finally {
      await fixture.close();
    }
  });

  it("assigns sequential seq and fences conflicting appends loudly", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await store.append(THREAD_ID, [
      {
        data: userMessageEvent("one"),
        createdAtMs: 1_000,
      },
      {
        data: userMessageEvent("two"),
        createdAtMs: 2_000,
      },
    ]);
    await store.append(THREAD_ID, [
      {
        data: {
          type: "mcp_provider_connected",
          provider: "github",
          credentialSubjectId: "U123",
        },
        createdAtMs: 3_000,
      },
    ]);

    const history = await store.loadHistory(THREAD_ID);
    expect(history.map((event) => event.seq)).toEqual([0, 1, 2]);
    expect(history.map((event) => event.schemaVersion)).toEqual([2, 2, 1]);
    expect(history.map((event) => event.data.type)).toEqual([
      "user_message",
      "user_message",
      "mcp_provider_connected",
    ]);

    // A writer that lost its lease and reuses seq 0 must fail on the PK.
    await expect(
      fixture.sql
        .db()
        .insert(juniorThreadEvents)
        .values({
          conversationId: THREAD_ID,
          seq: 0,
          historyVersion: 0,
          schemaVersion: 1,
          type: "agent_step",
          payload: { message: userMessage("clobber") },
          createdAt: new Date(4_000),
        }),
    ).rejects.toThrow(Error);
  });

  it("loads the latest matching structured event directly", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    const structured = (
      namespace: string,
      name: string,
      fingerprint: string,
    ) => ({
      type: "structured_event" as const,
      namespace,
      name,
      version: 1,
      content: { fingerprint },
    });

    await store.append(THREAD_ID, [
      {
        data: structured("junior", "agents_instructions_updated", "first"),
        createdAtMs: 1_000,
      },
      {
        data: structured("github", "pull_request_updated", "noise"),
        createdAtMs: 2_000,
      },
      {
        data: structured("junior", "agents_instructions_updated", "latest"),
        createdAtMs: 3_000,
      },
      {
        data: structured("junior", "authentication_linked", "newer-noise"),
        createdAtMs: 4_000,
      },
    ]);

    const event = await store.loadLatestStructuredEvent(
      THREAD_ID,
      "junior",
      "agents_instructions_updated",
    );
    expect(event?.seq).toBe(2);
    expect(event?.data).toMatchObject({
      type: "structured_event",
      namespace: "junior",
      name: "agents_instructions_updated",
      content: { fingerprint: "latest" },
    });
  });

  it("loads the latest user instruction", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await store.append(THREAD_ID, [
      {
        data: userMessageEvent("first instruction", "instruction"),
        createdAtMs: 1_000,
      },
      {
        data: userMessageEvent("ambient context"),
        createdAtMs: 2_000,
      },
      {
        data: {
          type: "mcp_provider_connected",
          provider: "github",
          credentialSubjectId: "U123",
        },
        createdAtMs: 3_000,
      },
      {
        data: userMessageEvent("latest instruction", "instruction"),
        createdAtMs: 4_000,
      },
    ]);

    const event = await store.loadLatestInstruction(THREAD_ID);
    expect(event?.seq).toBe(3);
    expect(event?.data).toMatchObject({
      type: "user_message",
      content: userMessage("latest instruction").content,
      provenance: { authority: "instruction" },
    });
  });

  it("does not refresh a conversation for duplicate appends", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    const firstEvent = {
      data: userMessageEvent("first", "instruction"),
      idempotencyKey: "event:first",
      createdAtMs: 1_000,
    };

    await store.append(THREAD_ID, [firstEvent]);
    await fixture.sql
      .db()
      .update(juniorThreads)
      .set({ transcriptPurgedAt: new Date(2_500) })
      .where(eq(juniorThreads.conversationId, THREAD_ID));

    const readConversationTimestamps = async () => {
      const [row] = await fixture.sql
        .db()
        .select({
          lastActivityAt: juniorThreads.lastActivityAt,
          transcriptPurgedAt: juniorThreads.transcriptPurgedAt,
          updatedAt: juniorThreads.updatedAt,
        })
        .from(juniorThreads)
        .where(eq(juniorThreads.conversationId, THREAD_ID));
      return row;
    };
    const archived = await readConversationTimestamps();

    await store.append(THREAD_ID, [{ ...firstEvent, createdAtMs: 9_000 }]);

    expect(await readConversationTimestamps()).toEqual(archived);

    await store.append(THREAD_ID, [
      { ...firstEvent, createdAtMs: 10_000 },
      {
        data: userMessageEvent("second", "instruction"),
        idempotencyKey: "event:second",
        createdAtMs: 8_000,
      },
    ]);

    expect(await readConversationTimestamps()).toEqual({
      lastActivityAt: new Date(8_000),
      transcriptPurgedAt: null,
      updatedAt: new Date(8_000),
    });
    expect(
      (await store.loadHistory(THREAD_ID)).map((event) => ({
        idempotencyKey: event.idempotencyKey,
        seq: event.seq,
      })),
    ).toEqual([
      { idempotencyKey: "event:first", seq: 0 },
      { idempotencyKey: "event:second", seq: 1 },
    ]);
  });

  it("deduplicates repeated keys within one append without leaving seq gaps", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    const appended = await store.append(THREAD_ID, [
      {
        idempotencyKey: "event:repeated",
        createdAtMs: 1_000,
        data: {
          type: "mcp_provider_connected",
          provider: "github",
          credentialSubjectId: "U123",
        },
      },
      {
        idempotencyKey: "event:repeated",
        createdAtMs: 2_000,
        data: {
          type: "mcp_provider_connected",
          provider: "linear",
          credentialSubjectId: "U123",
        },
      },
      {
        idempotencyKey: "event:next",
        createdAtMs: 3_000,
        data: {
          type: "mcp_provider_connected",
          provider: "sentry",
          credentialSubjectId: "U123",
        },
      },
    ]);

    expect(appended).toEqual([
      { historyVersion: 0, seq: 0 },
      { historyVersion: 0, seq: 1 },
    ]);
    expect(
      (await store.loadHistory(THREAD_ID)).map((event) => ({
        idempotencyKey: event.idempotencyKey,
        provider:
          event.data.type === "mcp_provider_connected"
            ? event.data.provider
            : undefined,
        seq: event.seq,
      })),
    ).toEqual([
      { idempotencyKey: "event:repeated", provider: "github", seq: 0 },
      { idempotencyKey: "event:next", provider: "sentry", seq: 1 },
    ]);
  });

  it("persists only the first conflicting terminal turn event", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    const lifecycle = new ThreadTurnLifecycleService(store, {
      app: testApp(),
      watchQueue: createThreadWorkQueueTestAdapter,
    });
    await lifecycle.start({
      conversationId: THREAD_ID,
      createdAtMs: 1_000,
      inputMessageIds: ["message-1"],
      surface: "internal",
      turnId: "turn-conflict",
    });

    await Promise.all([
      lifecycle.complete({
        conversationId: THREAD_ID,
        createdAtMs: 2_000,
        outcome: "success",
        turnId: "turn-conflict",
      }),
      lifecycle.fail({
        conversationId: THREAD_ID,
        createdAtMs: 2_000,
        failureCode: "delivery_failed",
        turnId: "turn-conflict",
      }),
    ]);

    const history = await store.loadHistory(THREAD_ID);
    expect(history.map((event) => event.data.type)).toEqual([
      "turn_started",
      expect.stringMatching(/^turn_(?:completed|failed)$/),
    ]);
    expect(
      history.filter((event) => event.idempotencyKey?.endsWith(":terminal")),
    ).toHaveLength(1);
  });

  it("returns only the active history version", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await store.append(THREAD_ID, [
      {
        data: userMessageEvent("epoch0-a"),
        createdAtMs: 1_000,
      },
      {
        data: userMessageEvent("epoch0-b"),
        createdAtMs: 2_000,
      },
    ]);
    await store.replaceHistory(THREAD_ID, {
      createdAtMs: 3_000,
      data: {
        type: "compaction",
        modelId: "test/model",
        replacementHistory: [{ item: userMessageEvent("epoch1\u0000summary") }],
      },
    });

    await expect(store.loadCurrentHistoryVersion(THREAD_ID)).resolves.toBe(1);
    const current = await store.loadCurrentHistory(THREAD_ID);
    expect(current.map((event) => event.historyVersion)).toEqual([1]);
    expect(current.map((event) => event.data.type)).toEqual(["compaction"]);
    expect(current.map((event) => event.seq)).toEqual([2]);
    expect(current[0]?.data).toMatchObject({
      replacementHistory: [{ item: userMessageEvent("epoch1\u0000summary") }],
    });

    const history = await store.loadHistory(THREAD_ID);
    expect(history.map((event) => event.historyVersion)).toEqual([0, 0, 1]);
  }, 15_000);

  it("loads exactly the history version containing an event cursor", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await store.append(THREAD_ID, [
      {
        data: userMessageEvent("epoch0-a"),
        createdAtMs: 1_000,
      },
      {
        data: userMessageEvent("epoch0-b"),
        createdAtMs: 2_000,
      },
    ]);
    await store.replaceHistory(THREAD_ID, {
      createdAtMs: 3_000,
      data: {
        type: "compaction",
        modelId: "test/model",
        replacementHistory: [{ item: userMessageEvent("epoch1-summary") }],
      },
    });
    await store.append(THREAD_ID, [
      {
        data: {
          type: "mcp_provider_connected",
          provider: "github",
          credentialSubjectId: "U123",
        },
        createdAtMs: 4_000,
      },
    ]);
    await store.replaceHistory(THREAD_ID, {
      createdAtMs: 5_000,
      data: {
        type: "compaction",
        modelId: "test/model",
        replacementHistory: [{ item: userMessageEvent("epoch2-message") }],
      },
    });

    expect(
      (await store.loadHistoryContaining(THREAD_ID, 0))?.map((event) => [
        event.seq,
        event.historyVersion,
      ]),
    ).toEqual([
      [0, 0],
      [1, 0],
    ]);
    expect(
      (await store.loadHistoryContaining(THREAD_ID, 2))?.map(
        (event) => event.seq,
      ),
    ).toEqual([2, 3]);
    expect(
      (await store.loadHistoryContaining(THREAD_ID, 4))?.map(
        (event) => event.seq,
      ),
    ).toEqual([4]);
    await expect(
      store.loadHistoryContaining(THREAD_ID, 99),
    ).resolves.toBeUndefined();
  });

  it("does not decode events after a fixed epoch boundary", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    await store.append(THREAD_ID, [
      {
        data: userMessageEvent("committed"),
        createdAtMs: 1_000,
      },
      {
        data: {
          type: "mcp_provider_connected",
          provider: "github",
          credentialSubjectId: "U123",
        },
        createdAtMs: 2_000,
      },
    ]);
    await fixture.sql.execute(
      `
INSERT INTO junior_conversation_events (
  conversation_id, seq, history_version, schema_version, type, payload, created_at
) VALUES ($1, 2, 0, 1, 'message', '{}'::jsonb, $2)
`,
      [THREAD_ID, new Date(3_000).toISOString()],
    );

    await expect(store.loadHistoryContaining(THREAD_ID, 1, 1)).resolves.toEqual(
      [
        expect.objectContaining({ seq: 0 }),
        expect.objectContaining({ seq: 1 }),
      ],
    );
    await expect(store.loadHistoryContaining(THREAD_ID, 1)).rejects.toThrow(
      /Invalid input/,
    );
  });

  it("narrow reads do not decode unrelated or superseded events", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await fixture.sql.execute(
      `
INSERT INTO junior_conversation_events (
  conversation_id, seq, history_version, schema_version, type, payload, created_at
) VALUES
  ($1, 0, 0, 1, 'message', '{}'::jsonb, $2),
  ($1, 1, 0, 1, 'messages_summarized', '{}'::jsonb, $2),
  ($1, 2, 0, 1, 'message', $3::jsonb, $2),
  ($1, 3, 0, 1, 'messages_summarized', $4::jsonb, $2)
`,
      [
        THREAD_ID,
        new Date(1_000).toISOString(),
        JSON.stringify({ messageId: "m1", role: "user", text: "hello" }),
        // Rows from thread compaction also have summaries.
        JSON.stringify({
          historyFromSeq: 2,
          compactions: [
            {
              coveredMessageCount: 1,
              createdAtMs: 1_000,
              id: "compaction-1",
              summary: "Earlier context",
            },
          ],
        }),
      ],
    );

    await expect(store.loadMessageHistory(THREAD_ID)).resolves.toEqual({
      events: [
        expect.objectContaining({
          seq: 2,
          data: expect.objectContaining({
            type: "message",
            messageId: "m1",
          }),
        }),
      ],
      historyFromSeq: 2,
    });
  });

  it("trims the oldest Messages without a model call and later loads start at the window", async () => {
    const events = testApp().stores.events;
    await events.append(
      THREAD_ID,
      Array.from({ length: 2_000 }, (_, index) => ({
        data: {
          type: "message" as const,
          messageId: `message-${index}`,
          role: "user" as const,
          text: "x".repeat(3_200),
        },
        createdAtMs: index + 1,
      })),
    );
    const conversation = coerceThreadState({});
    await hydrateThreadMessages(testApp(), {
      conversation,
      conversationId: THREAD_ID,
    });

    // The next thread context delta needs Messages after the cursor.
    const cursor = conversation.messages[99]!.seq;
    expect(
      await trimThreadMessages(
        conversation,
        testApp().config.bot,
        async () => cursor,
      ),
    ).toBe(true);
    expect(conversation.messages[0]?.id).toBe("message-100");

    expect(
      await trimThreadMessages(
        conversation,
        testApp().config.bot,
        async () => undefined,
      ),
    ).toBe(true);
    const kept = conversation.messages.map((message) => message.id);
    expect(kept.length).toBeLessThan(2_000 - 864);
    expect(conversation.historyFromSeq).toBe(conversation.messages[0]?.seq);

    await persistThreadMessageWindow(testApp(), {
      conversationId: THREAD_ID,
      historyFromSeq: conversation.historyFromSeq!,
    });
    const reloaded = coerceThreadState({});
    await hydrateThreadMessages(testApp(), {
      conversation: reloaded,
      conversationId: THREAD_ID,
    });
    expect(reloaded.messages.map((message) => message.id)).toEqual(kept);
    expect(reloaded.historyFromSeq).toBe(conversation.historyFromSeq);
  }, 30_000);

  it("round trips provider-neutral isolated subagent history", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    const data = {
      type: "subagent_started" as const,
      subagentInvocationId: "future-subagent-call",
      subagentKind: "task",
      childConversationId: "subagent:future-child",
    };

    await store.append(THREAD_ID, [{ data, createdAtMs: 1_000 }]);

    expect((await store.loadHistory(THREAD_ID))[0]?.data).toEqual(data);
  });

  it("rolls back a failed history replacement transaction", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    await store.append(THREAD_ID, [
      {
        data: userMessageEvent("epoch0"),
        createdAtMs: 1_000,
      },
    ]);

    // Force a failure inside the replacement transaction after its writes.
    const failing: JuniorSqlDatabase = {
      db: () => fixture.sql.db(),
      withLock: (name, callback) =>
        fixture.sql.withLock(name, async () => {
          await callback();
          throw new Error("epoch write failed");
        }),
      transaction: (callback) => fixture.sql.transaction(callback),
    };
    const failingStore = createSqlThreadEventStore(failing, testApp().state);

    await expect(
      failingStore.replaceHistory(THREAD_ID, {
        createdAtMs: 2_000,
        data: {
          type: "compaction",
          modelId: "test/model",
          replacementHistory: [{ item: userMessageEvent("never") }],
        },
      }),
    ).rejects.toThrow("epoch write failed");

    const history = await store.loadHistory(THREAD_ID);
    expect(history.map((event) => event.historyVersion)).toEqual([0]);
    expect(history.some((event) => event.data.type === "compaction")).toBe(
      false,
    );
  });

  it.each([
    { schemaVersion: 1, type: "bogus_type", payload: {} },
    {
      schemaVersion: 2,
      type: "mcp_provider_connected",
      payload: { provider: "github" },
    },
  ])(
    "preserves unsupported stored events as opaque facts %#",
    async ({ schemaVersion, type, payload }) => {
      const fixture = createConfiguredJuniorSqlFixture(testApp());

      await seedThread(fixture, THREAD_ID);
      const store = createSqlThreadEventStore(fixture.sql, testApp().state);

      await fixture.sql.execute(
        `
INSERT INTO junior_conversation_events (
  conversation_id, seq, history_version, schema_version, type, payload, created_at
) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
`,
        [
          THREAD_ID,
          0,
          0,
          schemaVersion,
          type,
          JSON.stringify(payload),
          new Date(1_000).toISOString(),
        ],
      );

      await expect(store.loadHistory(THREAD_ID)).resolves.toEqual([
        {
          schemaVersion,
          seq: 0,
          historyVersion: 0,
          createdAtMs: 1_000,
          data: {
            type: "unknown",
            originalType: type,
            payload,
          },
        },
      ]);
    },
  );

  it("rejects malformed payloads for supported stored events", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await fixture.sql.execute(
      `
INSERT INTO junior_conversation_events (
  conversation_id, seq, history_version, schema_version, type, payload, created_at
) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
`,
      [
        THREAD_ID,
        0,
        0,
        1,
        "mcp_provider_connected",
        JSON.stringify({}),
        new Date(1_000).toISOString(),
      ],
    );

    await expect(store.loadHistory(THREAD_ID)).rejects.toThrow(/Invalid input/);
  });

  it("uses physical event columns as authoritative when decoding rows", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);

    await fixture.sql.execute(
      `
INSERT INTO junior_conversation_events (
  conversation_id, seq, history_version, schema_version, type, payload, created_at
) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
`,
      [
        THREAD_ID,
        0,
        0,
        1,
        "mcp_provider_connected",
        JSON.stringify({
          type: "message",
          provider: "github",
          credentialSubjectId: "U123",
        }),
        new Date(1_000).toISOString(),
      ],
    );

    await expect(store.loadHistory(THREAD_ID)).resolves.toEqual([
      {
        schemaVersion: 1,
        seq: 0,
        historyVersion: 0,
        createdAtMs: 1_000,
        data: {
          type: "mcp_provider_connected",
          provider: "github",
          credentialSubjectId: "U123",
        },
      },
    ]);
  });

  it("records message and handled facts idempotently", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    const store = createSqlThreadEventStore(fixture.sql, testApp().state);
    await store.append(THREAD_ID, [
      {
        idempotencyKey: "message:m1",
        data: {
          type: "message",
          messageId: "m1",
          role: "user",
          text: "first",
        },
        createdAtMs: 1_000,
      },
      {
        idempotencyKey: "message:m2",
        data: {
          type: "message",
          messageId: "m2",
          role: "assistant",
          text: "reply",
        },
        createdAtMs: 2_000,
      },
    ]);
    await store.append(THREAD_ID, [
      {
        idempotencyKey: "message:m1",
        data: {
          type: "message",
          messageId: "m1",
          role: "user",
          text: "changed",
        },
        createdAtMs: 9_000,
      },
      {
        idempotencyKey: "message:m1:handled",
        data: { type: "message_handled", messageId: "m1" },
        createdAtMs: 5_000,
      },
      {
        idempotencyKey: "message:m1:handled",
        data: { type: "message_handled", messageId: "m1" },
        createdAtMs: 9_000,
      },
    ]);
    const history = await store.loadMessageHistory(THREAD_ID);
    expect(projectThreadMessages(history)).toEqual([
      {
        id: "m1",
        role: "user",
        text: "first",
        createdAtMs: 1_000,
        meta: { replied: true },
        seq: 0,
      },
      {
        id: "m2",
        role: "assistant",
        text: "reply",
        createdAtMs: 2_000,
        seq: 1,
      },
    ]);
    expect(await store.loadHistory(THREAD_ID)).toHaveLength(3);
  });

  it("advances last_activity_at on content writes without regressing on backdated content", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    async function lastActivityMs(): Promise<number> {
      const rows = await fixture.sql
        .db()
        .select({ lastActivityAt: juniorThreads.lastActivityAt })
        .from(juniorThreads)
        .where(eq(juniorThreads.conversationId, THREAD_ID));
      return rows[0]!.lastActivityAt.getTime();
    }

    // Seed an old activity clock; content writes must refresh the window.
    await seedThread(fixture, THREAD_ID);
    await fixture.sql
      .db()
      .update(juniorThreads)
      .set({ lastActivityAt: new Date(1_000) })
      .where(eq(juniorThreads.conversationId, THREAD_ID));
    const events = createSqlThreadEventStore(fixture.sql, testApp().state);

    await events.append(THREAD_ID, [
      {
        data: {
          type: "message",
          messageId: "m1",
          role: "user",
          text: "newer",
        },
        createdAtMs: 5_000,
      },
    ]);
    expect(await lastActivityMs()).toBe(5_000);

    await events.append(THREAD_ID, [
      {
        data: {
          type: "message",
          messageId: "m0",
          role: "user",
          text: "older",
        },
        createdAtMs: 2_000,
      },
      {
        data: {
          type: "message",
          messageId: "m2",
          role: "assistant",
          text: "newest",
        },
        createdAtMs: 6_500,
      },
    ]);
    expect(await lastActivityMs()).toBe(6_500);

    // Event appends advance the clock too, and also never regress it.
    await events.append(THREAD_ID, [
      {
        data: userMessageEvent("newest"),
        createdAtMs: 8_000,
      },
    ]);
    expect(await lastActivityMs()).toBe(8_000);
    await events.append(THREAD_ID, [
      {
        data: userMessageEvent("backdated"),
        createdAtMs: 3_000,
      },
    ]);
    expect(await lastActivityMs()).toBe(8_000);
  });

  it("purges conversation events for a conversation and its descendants", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    await seedThread(fixture, THREAD_ID);
    await seedThread(fixture, CHILD_THREAD_ID, THREAD_ID);
    const events = createSqlThreadEventStore(fixture.sql, testApp().state);

    for (const conversationId of [THREAD_ID, CHILD_THREAD_ID]) {
      await events.append(conversationId, [
        {
          data: userMessageEvent("hi"),
          createdAtMs: 1_000,
        },
        {
          data: {
            type: "message",
            messageId: "m1",
            role: "user",
            text: "hi",
          },
          createdAtMs: 1_000,
        },
      ]);
    }

    await purgeThread({ ...testApp(), sql: fixture.sql }, THREAD_ID, {
      nowMs: 5_000,
    });

    for (const conversationId of [THREAD_ID, CHILD_THREAD_ID]) {
      expect(await events.loadHistory(conversationId)).toEqual([]);
    }

    const rows = await fixture.sql
      .db()
      .select({
        conversationId: juniorThreads.conversationId,
        transcriptPurgedAt: juniorThreads.transcriptPurgedAt,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, THREAD_ID));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.transcriptPurgedAt).toBeInstanceOf(Date);

    await events.append(THREAD_ID, [
      {
        data: userMessageEvent("new history"),
        createdAtMs: 6_000,
      },
      {
        data: {
          type: "message",
          messageId: "m2",
          role: "user",
          text: "new history",
        },
        createdAtMs: 6_000,
      },
    ]);

    expect(await events.loadHistory(THREAD_ID)).toHaveLength(2);
    const reopened = await fixture.sql
      .db()
      .select({
        transcriptPurgedAt: juniorThreads.transcriptPurgedAt,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, THREAD_ID));
    expect(reopened[0]?.transcriptPurgedAt).toBe(null);
  });
});
