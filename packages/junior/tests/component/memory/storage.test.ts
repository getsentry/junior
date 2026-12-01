import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { createMemoryState as createMemoryStateAdapter } from "@chat-adapter/state-memory";
import { randomUUID } from "node:crypto";
import { strictProviderSchemaProblems } from "@sentry/junior-testing/structured-output";
import {
  createEventSource,
  createWebSource,
  createLocalSource,
  createSlackSource,
  pluginApiRouteRequestContextSchema,
  PluginToolInputError,
  type HeartbeatHookContext,
  type PluginCache,
  type PluginConversationEventValue,
  type PluginLogger,
  type PluginModel,
  type PluginReranker,
  type PluginRunTranscriptEntry,
  type PluginState,
  type PluginTaskContext,
  type ToolRegistrationHookContext,
  type Actor,
} from "@sentry/junior-plugin-api";
import { Command, CommanderError } from "commander";
import * as z from "zod";
import { eq, isNotNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { CONTENT_VERSION_HEADER } from "@/api/schema";
import * as memorySqlSchema from "@/db/schema/memory";
import {
  conversationMemoryListResponseSchema,
  createMemoryApi,
  memoryApiSchema,
  memoryDashboardResponseSchema,
  memoryListResponseSchema,
} from "@/chat/memory/api";
import {
  createMemoryAgent,
  type CreateMemoryRequest,
} from "@/chat/memory/agent";
import { createMemoryCliCommand } from "@/chat/memory/cli";
import {
  createMemoryRegistration,
  memoryRegistration,
} from "@/chat/memory/registration";
import { processMemorySession } from "@/chat/memory/process-session";
import { reembedMemories } from "@/chat/memory/reembed";
import { createPluginState } from "@/chat/plugins/state";
import { memoryArchiveTool } from "@/chat/memory/tools/archive";
import { memoryCreateTool } from "@/chat/memory/tools/create";
import { memoryListTool } from "@/chat/memory/tools/list";
import { memoryRestoreTool } from "@/chat/memory/tools/restore";
import { memorySearchTool } from "@/chat/memory/tools/search";
import type { MemoryReviewer } from "@/chat/memory/tool-support";
import { hashEmbeddedContent } from "@/chat/memory/embedding";
import { createMemoryStore, type MemoryDb } from "@/chat/memory/store";
import type {
  MemorySupersessionDecider,
  MemorySupersessionInput,
} from "@/chat/memory/store";
import { createMemoryFixture, type MemoryFixture } from "./fixture";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

const TEST_NOW_MS = Date.parse("2026-06-19T12:00:00.000Z");
const TEST_EMBEDDING_DIMENSIONS = 1536;

const noopLogger: PluginLogger = {
  error() {},
  info() {},
  warn() {},
};

const memoryState: PluginState = {
  async delete() {},
  async get() {
    return undefined;
  },
  async set() {},
  async setIfNotExists() {
    return true;
  },
  async withLock(_key, _ttlMs, callback) {
    return { acquired: true, value: await callback() };
  },
};

const memoryCache: PluginCache = {
  async get() {
    return undefined;
  },
  async getMany(keys) {
    return keys.map(() => undefined);
  },
  async getOrLoad(_key, load) {
    return (await load()).value;
  },
  async update() {},
  async delete() {},
};

function memoryHeartbeatContext(args: {
  embedder: HeartbeatHookContext["embedder"];
  fixture: MemoryFixture;
  nowMs: number;
  state?: PluginState;
}): HeartbeatHookContext {
  return {
    agent: {
      dispatch: vi.fn(),
      dispatchForIdentity: vi.fn(),
      get: vi.fn(),
    },
    annotations: {
      forConversation: vi.fn(),
      listObjects: vi.fn(),
      nameObject: vi.fn(),
      objectChanged: vi.fn(),
      objectsMoved: vi.fn(),
    },
    cache: memoryCache,
    codeChanges: {
      associateConversations: vi.fn(),
      associateRequesters: vi.fn(),
      list: vi.fn(),
      record: vi.fn(),
      recordActivity: vi.fn(),
      recordRepository: vi.fn(),
    },
    conversationChanges: { apply: vi.fn() },
    db: memoryDb(args.fixture),
    embedder: args.embedder,
    events: { publish: vi.fn() },
    log: noopLogger,
    nowMs: args.nowMs,
    plugin: { name: "memory" },
    inboxItems: { forConversation: vi.fn() },
    state: args.state ?? memoryState,
    tasks: { start: vi.fn() },
    users: { findLinkedIdentityIds: vi.fn(), readIdentity: vi.fn() },
  };
}

function createMemoryState(): PluginState {
  const values = new Map<string, unknown>();
  return {
    async delete(key) {
      values.delete(key);
    },
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return values.get(key) as T | undefined;
    },
    async set(key, value) {
      values.set(key, value);
    },
    async setIfNotExists(key, value) {
      if (values.has(key)) {
        return false;
      }
      values.set(key, value);
      return true;
    },
    async withLock(_key, _ttlMs, callback) {
      return { acquired: true, value: await callback() };
    },
  };
}

const defaultEmbedding = unitEmbedding(0);

function memoryDb(fixture: MemoryFixture): MemoryDb {
  return fixture.db();
}

/** Insert a stored private row, as memory wrote before it became public only. */
async function insertLegacyPrivateMemory(
  fixture: MemoryFixture,
  userId: string,
  content = "Prefers terse summaries.",
): Promise<string> {
  const id = `legacy-private-${randomUUID()}`;
  await memoryDb(fixture).insert(memorySqlSchema.juniorMemoryMemories).values({
    content,
    createdAtMs: TEST_NOW_MS,
    id,
    kind: "preference",
    observedAtMs: TEST_NOW_MS,
    scope: "private",
    scopeKey: userId,
    sourceKey: "slack:T123:D123:1718800000.000000",
    sourcePlatform: "slack",
    subjectKey: userId,
    subjectType: "user",
  });
  return id;
}

async function runMemoryCli(fixture: MemoryFixture, argv: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const definition = createMemoryCliCommand();
  let exitCode = 0;
  const io = {
    stderr: {
      write(text: string) {
        stderr.push(text);
      },
    },
    stdout: {
      write(text: string) {
        stdout.push(text);
      },
    },
    writeError: (text: string) => {
      stderr.push(text);
    },
    writeOutput: (text: string) => {
      stdout.push(text);
    },
  };
  const command = new Command(definition.name)
    .description(definition.summary)
    .exitOverride()
    .showHelpAfterError()
    .showSuggestionAfterError()
    .configureOutput({
      writeOut: (text) => {
        stdout.push(text);
      },
      writeErr: (text) => {
        stderr.push(text);
      },
      outputError: (text, write) => {
        write(text);
      },
    });
  definition.configure(command, {
    action(handler) {
      return async (...args) => {
        const result = await handler(
          {
            command: {
              name: definition.name,
              summary: definition.summary,
            },
            db: memoryDb(fixture),
            io,
            log: noopLogger,
            plugin: { name: "memory" },
          },
          ...args,
        );
        exitCode = result ?? 0;
      };
    },
  });

  try {
    await command.parseAsync(argv, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      exitCode = error.exitCode;
    } else {
      throw error;
    }
  }

  return {
    exitCode,
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
}

function unitEmbedding(
  index: number,
  dimensions: number = TEST_EMBEDDING_DIMENSIONS,
): number[] {
  const embedding = Array.from({ length: dimensions }, () => 0);
  embedding[index] = 1;
  return embedding;
}

function cosineEmbedding(cosine: number): number[] {
  const embedding = Array.from({ length: TEST_EMBEDDING_DIMENSIONS }, () => 0);
  embedding[0] = cosine;
  embedding[1] = Math.sqrt(1 - cosine * cosine);
  return embedding;
}

function createTestEmbedder(
  vectors: Record<string, number[]> = {},
  overrides: {
    dimensions?: number;
    model?: string;
    provider?: string;
  } = {},
) {
  const calls: string[][] = [];
  const inputTypes: Array<string | undefined> = [];
  const model = overrides.model ?? "test-embedding-model";
  const provider = overrides.provider ?? "test-embedding-provider";
  return {
    calls,
    inputTypes,
    model,
    provider,
    async embedTexts(input: { inputType?: string; texts: string[] }) {
      calls.push(input.texts);
      inputTypes.push(input.inputType);
      return {
        dimensions: overrides.dimensions ?? TEST_EMBEDDING_DIMENSIONS,
        model,
        provider,
        vectors: input.texts.map((text) => vectors[text] ?? defaultEmbedding),
      };
    },
  };
}

/** Fake reranker that scores each candidate memory by its content. */
function testReranker(
  score: (content: string) => number = () => 0.9,
): PluginReranker {
  return {
    async rerank({ documents }) {
      return { scores: documents.map(score) };
    },
  };
}

// Automatic recall ranks with the reranker and never calls the model.
const recallOnlyModel: PluginModel = {
  async completeObject() {
    throw new Error("automatic recall must not call the model");
  },
};

// Last-bucket costs of the dashboard test, by event name.
const DASHBOARD_DAY_COSTS: Record<string, { costUsd: number; events: number }> =
  {
    memories_captured: { costUsd: 0.0042, events: 1 },
    memories_recalled: { costUsd: 0.0011, events: 3 },
    task_model_called: { costUsd: 0.001, events: 2 },
    user_prompt_model_called: { costUsd: 0.0004, events: 2 },
  };
const DASHBOARD_HOUR_COSTS: Record<
  string,
  { costUsd: number; events: number }
> = {
  memories_captured: { costUsd: 0.0012, events: 1 },
  memories_recalled: { costUsd: 0.0003, events: 1 },
  task_model_called: { costUsd: 0.0008, events: 2 },
  user_prompt_model_called: { costUsd: 0.0002, events: 2 },
};

function extractionModel(
  memories: Array<{
    content: string;
    expiresAtMs?: number | null;
    kind: "preference" | "procedure" | "knowledge";
    evidenceMessageIndices?: number[];
    statesChange?: boolean;
  }>,
  contradictedMemories: Array<{
    evidenceMessageIndices: number[];
    memoryRef: string;
    replacementIndex: number | null;
  }> = [],
) {
  const calls: Parameters<PluginModel["completeObject"]>[0][] = [];
  const model: PluginModel = {
    async completeObject(input) {
      calls.push(input);
      const toResponseMemory = (memory: (typeof memories)[number]) => ({
        canonicalFact: memory.content,
        expiresAtMs: memory.expiresAtMs ?? null,
        kind: memory.kind,
        evidenceMessageIndices: memory.evidenceMessageIndices ?? [0],
        statesChange: memory.statesChange ?? false,
      });
      return {
        object: input.schema.parse({
          contradictedMemories,
          memories: memories.map(toResponseMemory),
        }),
      };
    },
  };
  return { calls, model };
}

/** Ids of the memories in a recall contribution. */
function recalledMemoryIds(memories: unknown): string[] {
  return z
    .array(z.object({ id: z.string() }))
    .parse(memories)
    .map((memory) => memory.id);
}

const defaultInstructionActor: Actor = {
  platform: "slack",
  teamId: "T123",
  userId: "U123",
};

/** A run-actor instruction transcript message. */
function instructionMessage(
  text: string,
  actor: Actor = defaultInstructionActor,
): PluginRunTranscriptEntry {
  return {
    type: "message",
    role: "user",
    text,
    provenance: { authority: "instruction", actor },
    isRunActor: true,
  };
}

/** An attributed public participant instruction that is not run authority. */
function nonRunActorInstructionMessage(
  text: string,
  actor: Actor,
): PluginRunTranscriptEntry {
  return {
    type: "message",
    role: "user",
    text,
    provenance: { authority: "instruction", actor },
    isRunActor: false,
  };
}

/** A non-run-actor ambient context transcript message. */
function contextMessage(text: string, actor?: Actor): PluginRunTranscriptEntry {
  return {
    type: "message",
    role: "user",
    text,
    provenance: { authority: "context", ...(actor ? { actor } : undefined) },
    isRunActor: false,
  };
}

const throwingExtractionModel: PluginModel = {
  async completeObject() {
    throw new Error("memory extraction should not run");
  },
};

function slackContext(
  overrides: {
    ownerUserId?: string;
    channelId?: string;
    teamId?: string;
    threadTs?: string;
    userId?: string;
  } = {},
) {
  const teamId = overrides.teamId ?? "T123";
  const channelId = overrides.channelId ?? "C123";
  const threadTs = overrides.threadTs ?? "1718800000.000000";
  const actorUserId = overrides.userId ?? "U123";
  return {
    conversationId: `slack:${channelId}:${threadTs}`,
    locationId: `location:${teamId}:${channelId}`,
    actor: {
      platform: "slack" as const,
      teamId,
      userId: actorUserId,
    },
    source: createSlackSource({
      teamId,
      channelId,
      // The Slack boundary supplies normalized public visibility for these
      // C-prefixed test channels unless a test overrides the channel id.
      visibility: channelId.startsWith("C") ? "public" : "private",
      messageTs: threadTs,
      threadTs,
    }),
    userId: overrides.ownerUserId ?? `user:${teamId}:${actorUserId}`,
  };
}

function slackDestination(context: ReturnType<typeof slackContext>) {
  return {
    platform: "slack" as const,
    teamId: context.source.teamId,
    channelId: context.source.channelId,
  };
}

function apiContext(
  overrides: {
    conversationId?: string;
    email?: string;
    userId?: string;
    visibility?: "public" | "private";
  } = {},
) {
  const conversationId =
    overrides.conversationId ?? "local:web:memory-dashboard";
  const email = overrides.email ?? "memory@example.com";
  return {
    conversationId,
    actor: {
      platform: "web" as const,
      userId: overrides.userId ?? `dashboard:${email}`,
      email,
    },
    source: createWebSource(conversationId, overrides.visibility ?? "public"),
    userId: `user:${email}`,
  };
}

function localContext(
  overrides: { conversationId?: string; userId?: string } = {},
) {
  const conversationId = overrides.conversationId ?? "local:junior:memory-test";
  return {
    conversationId,
    actor: {
      platform: "local" as const,
      userId: overrides.userId ?? "local-user",
    },
    source: createLocalSource(conversationId),
    userId: `user:local:${overrides.userId ?? "local-user"}`,
  };
}

function memoryUsers(userId: string) {
  const identity = {
    id: `identity:${userId}`,
    provider: "test",
    providerSubjectId: userId,
  };
  return {
    async resolveActor() {
      return {
        identity,
        user: {
          email: `${userId.replaceAll(":", "-")}@example.com`,
          id: userId,
          identities: [identity],
        },
      };
    },
  };
}

type MemoryTaskContext = PluginTaskContext;

function completedRun(
  overrides: Partial<
    Awaited<ReturnType<MemoryTaskContext["run"]["load"]>>
  > = {},
): NonNullable<Awaited<ReturnType<MemoryTaskContext["run"]["load"]>>> {
  const runtime = slackContext();
  return {
    actorUserId: runtime.userId,
    completedAtMs: TEST_NOW_MS,
    conversationId: runtime.conversationId,
    destination: slackDestination(runtime),
    transcript: [
      instructionMessage("I prefer terse PR summaries."),
      {
        type: "message",
        role: "assistant",
        text: "Got it.",
      },
    ],
    actor: runtime.actor,
    actors: [runtime.actor],
    runId: "slack-turn-1",
    source: runtime.source,
    ...overrides,
  };
}

function processSessionContext(
  overrides: Partial<MemoryTaskContext> = {},
): MemoryTaskContext {
  const run =
    overrides.run ??
    ({
      async load() {
        return completedRun();
      },
    } satisfies MemoryTaskContext["run"]);
  return {
    cache: memoryCache,
    db: overrides.db ?? {},
    embedder: overrides.embedder ?? createTestEmbedder(),
    events:
      overrides.events ??
      ({
        async emit() {},
      } satisfies MemoryTaskContext["events"]),
    id: "plugin-task-memory",
    log: noopLogger,
    model:
      overrides.model ??
      extractionModel([
        {
          kind: "preference",
          content: "terse PR summaries",
        },
      ]).model,
    name: "processSession",
    plugin: { name: "memory" },
    run,
    state: memoryState,
    turnEvents: overrides.turnEvents ?? recalledTurnEvents([]),
    ...overrides,
  };
}

/** Turn events that hold one automatic recall of `ids`. */
function recalledTurnEvents(ids: string[]): MemoryTaskContext["turnEvents"] {
  return {
    async list({ eventName }) {
      if (eventName !== "memories_recalled") return [];
      return [
        {
          content: { memories: ids },
          createdAt: new Date(TEST_NOW_MS).toISOString(),
          seq: 1,
          turnId: "slack-turn-1",
          version: 1,
        },
      ];
    },
  };
}

function testCanonicalContent(content: string): string {
  return content.replace(/^I prefer /, "Prefers ").replace(/^I use /, "Uses ");
}

function allowMemory(
  target: "actor" | "conversation",
  onRequest?: (request: CreateMemoryRequest) => void,
): MemoryReviewer {
  return {
    reviewCreateRequest(candidate) {
      onRequest?.(candidate);
      return {
        decision: "store",
        kind: target === "actor" ? "preference" : "knowledge",
        content: testCanonicalContent(candidate.content),
        ...(candidate.expiresAtMs !== undefined
          ? { expiresAtMs: candidate.expiresAtMs }
          : undefined),
      };
    },
  };
}

const rejectMemory: MemoryReviewer = {
  reviewCreateRequest() {
    return {
      decision: "reject",
      reason: "not_public_shareable",
    };
  },
};

describe("memory plugin storage", () => {
  it("normalizes structured review responses", async () => {
    const calls: Parameters<PluginModel["completeObject"]>[0][] = [];
    const model: PluginModel = {
      async completeObject(input) {
        calls.push(input);
        return {
          object: input.schema.parse({
            decision: "store",
            kind: "preference",
            canonicalFact: "Uses qa-structured-output in CLI QA.",
            expiresAtMs: null,
            reason: null,
          }),
        };
      },
    };
    const agent = createMemoryAgent(model);

    await expect(
      agent.reviewCreateRequest({
        content: "I use qa-structured-output in CLI QA.",
        runtimeContext: localContext(),
      }),
    ).resolves.toEqual({
      decision: "store",
      kind: "preference",
      content: "Uses qa-structured-output in CLI QA.",
    });
    expect(
      calls.map((call) => strictProviderSchemaProblems(call.schema)),
    ).toEqual([[]]);
  });

  it("registers explicit model id as memory plugin model configuration", () => {
    const plugin = createMemoryRegistration({
      modelId: "anthropic/claude-sonnet-4.6",
    });

    expect(plugin.model).toEqual({
      structuredModelId: "anthropic/claude-sonnet-4.6",
    });
  });

  it("defaults memory extraction to the host default model", () => {
    useConfig({}, { AI_MEMORY_MODEL: undefined });

    expect(memoryRegistration().model).toEqual({
      structuredModel: "default",
    });
  });

  it("configures automatic recall and passive extraction independently", () => {
    const defaults = createMemoryRegistration();
    expect(defaults.hooks?.userPrompt).toBeTypeOf("function");
    expect(defaults.tasks?.["processSession"]).toBeDefined();

    const withoutRecall = createMemoryRegistration({ disableRecall: true });
    expect(withoutRecall.hooks?.userPrompt).toBeUndefined();
    expect(withoutRecall.tasks?.["processSession"]).toBeDefined();

    const withoutExtraction = createMemoryRegistration({
      disableExtraction: true,
    });
    expect(withoutExtraction.hooks?.userPrompt).toBeTypeOf("function");
    expect(withoutExtraction.tasks?.["processSession"]).toBeUndefined();

    const withoutEither = createMemoryRegistration({
      disableExtraction: true,
      disableRecall: true,
    });
    expect(withoutEither.hooks?.userPrompt).toBeUndefined();
    expect(withoutEither.tasks?.["processSession"]).toBeUndefined();
  });

  it("disables memory write tools outside a public main Conversation", () => {
    const plugin = createMemoryRegistration();
    const toolStates = (source: ToolRegistrationHookContext["source"]) =>
      Object.fromEntries(
        Object.keys(plugin.hooks?.tools?.() ?? {}).map((name) => [
          name,
          plugin.hooks?.disabledTools?.({
            source,
          } as ToolRegistrationHookContext)[name] ?? "enabled",
        ]),
      );

    // Every Source gets the same tools, so the cached tool list stays the same.
    const disabled =
      "Only a person's message in a public Conversation can write memory.";
    const readOnly = {
      archiveMemory: disabled,
      createMemory: disabled,
      listMemories: "enabled",
      restoreMemory: disabled,
      searchMemories: "enabled",
    };
    expect(toolStates({ kind: "parent_message" })).toEqual(readOnly);
    expect(
      toolStates(
        createSlackSource({
          channelId: "D123",
          teamId: "T123",
          visibility: "private",
        }),
      ),
    ).toEqual(readOnly);
    expect(
      toolStates(createWebSource("web:memory-private", "private")),
    ).toEqual(readOnly);
    expect(
      toolStates(
        createSlackSource({
          channelId: "C123",
          teamId: "T123",
          visibility: "public",
        }),
      ),
    ).toEqual({
      archiveMemory: "enabled",
      createMemory: "enabled",
      listMemories: "enabled",
      restoreMemory: "enabled",
      searchMemories: "enabled",
    });
  });

  it("parses canonical actor extraction into stored memory text", async () => {
    const model: PluginModel = {
      async completeObject(input) {
        return {
          object: input.schema.parse({
            contradictedMemories: [],
            memories: [
              {
                canonicalFact:
                  "Prefers causes before mitigations in incident writeups.",
                expiresAtMs: null,
                kind: "preference",
                evidenceMessageIndices: [0],
                statesChange: false,
              },
            ],
          }),
        };
      },
    };
    const agent = createMemoryAgent(model);

    await expect(
      agent.extractSessionMemories({
        existingMemories: [],
        recalledMemories: [],
        transcript: [
          {
            type: "message",
            role: "user",
            text: "For incident writeups, causes go before mitigations.",
          },
          {
            type: "message",
            role: "assistant",
            text: "Got it.",
          },
        ],
        actors: [localContext().actor],
        runtimeContext: localContext(),
      }),
    ).resolves.toEqual({
      contradicted: [],
      memories: [
        {
          content: "Prefers causes before mitigations in incident writeups.",
          expiresAtMs: null,
          kind: "preference",
          evidenceMessageIndices: [0],
          statesChange: false,
        },
      ],
    });
  });

  it("accepts up to five passive extraction memories", async () => {
    const model: PluginModel = {
      async completeObject(input) {
        return {
          object: input.schema.parse({
            contradictedMemories: [],
            memories: [
              {
                canonicalFact: "Fact one.",
                expiresAtMs: null,
                kind: "knowledge",
                evidenceMessageIndices: [0],
                statesChange: false,
              },
              {
                canonicalFact: "Fact two.",
                expiresAtMs: null,
                kind: "knowledge",
                evidenceMessageIndices: [0],
                statesChange: false,
              },
              {
                canonicalFact: "Prefers one.",
                expiresAtMs: null,
                kind: "preference",
                evidenceMessageIndices: [0],
                statesChange: false,
              },
              {
                canonicalFact: "Prefers two.",
                expiresAtMs: null,
                kind: "preference",
                evidenceMessageIndices: [0],
                statesChange: false,
              },
              {
                canonicalFact: "Procedure one.",
                expiresAtMs: null,
                kind: "procedure",
                evidenceMessageIndices: [0],
                statesChange: false,
              },
            ],
          }),
        };
      },
    };
    const agent = createMemoryAgent(model);

    const result = await agent.extractSessionMemories({
      existingMemories: [],
      recalledMemories: [],
      transcript: [
        {
          type: "message",
          role: "user",
          text: "Store several durable facts.",
        },
      ],
      actors: [localContext().actor],
      runtimeContext: localContext(),
    });

    expect(result.memories).toHaveLength(5);
  });

  it("rejects passive extraction responses with more than five memories", async () => {
    const model: PluginModel = {
      async completeObject(input) {
        return {
          object: input.schema.parse({
            memories: Array.from({ length: 6 }, (_, index) => ({
              canonicalFact: `Fact ${index + 1}.`,
              expiresAtMs: null,
              kind: "knowledge",
              evidenceMessageIndices: [0],
              statesChange: false,
            })),
          }),
        };
      },
    };
    const agent = createMemoryAgent(model);

    await expect(
      agent.extractSessionMemories({
        existingMemories: [],
        recalledMemories: [],
        transcript: [
          {
            type: "message",
            role: "user",
            text: "Store several durable facts.",
          },
        ],
        actors: [localContext().actor],
        runtimeContext: localContext(),
      }),
    ).rejects.toThrow("Too big");
  });

  it("uses AI_MEMORY_MODEL as the memory plugin model default", async () => {
    useConfig({}, { AI_MEMORY_MODEL: "anthropic/claude-sonnet-4.6" });

    expect(memoryRegistration().model).toEqual({
      structuredModelId: "anthropic/claude-sonnet-4.6",
    });
  });

  it("normalizes structured rejection responses", async () => {
    const model: PluginModel = {
      async completeObject(input) {
        return {
          object: input.schema.parse({
            decision: "reject",
            kind: null,
            canonicalFact: null,
            expiresAtMs: null,
            reason: "not_public_shareable",
          }),
        };
      },
    };
    const agent = createMemoryAgent(model);

    await expect(
      agent.reviewCreateRequest({
        content: "remember this",
        runtimeContext: localContext(),
      }),
    ).resolves.toEqual({
      decision: "reject",
      reason: "not_public_shareable",
    });
  });

  it("extracts and stores accepted memories from completed sessions", async () => {
    const fixture = await createMemoryFixture();

    try {
      const emitted: Parameters<MemoryTaskContext["events"]["emit"]>[0][] = [];
      const { model } = extractionModel([
        {
          kind: "preference",
          content: "Prefers QA notes that mention database row checks.",
        },
        {
          content: "Deploy runbooks live in Notion.",
          kind: "knowledge",
        },
      ]);
      const embedder = createTestEmbedder();

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          embedder,
          events: {
            async emit(event) {
              emitted.push(event);
            },
          },
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  instructionMessage(
                    "I prefer QA notes that mention database row checks. Deploy runbooks live in Notion.",
                  ),
                  {
                    type: "message",
                    role: "assistant",
                    text: "I will keep that in mind.",
                  },
                ],
              });
            },
          },
        }),
      );

      const rows = await memoryDb(fixture)
        .select()
        .from(memorySqlSchema.juniorMemoryMemories)
        .orderBy(memorySqlSchema.juniorMemoryMemories.createdAtMs);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            content: "Prefers QA notes that mention database row checks.",
            scope: "public",
            sourcePlatform: "slack",
            subjectType: "user",
            kind: "preference",
          }),
          expect.objectContaining({
            content: "Deploy runbooks live in Notion.",
            scope: "public",
            sourcePlatform: "slack",
            subjectType: "conversation",
            kind: "knowledge",
          }),
        ]),
      );
      expect(rows).toHaveLength(2);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.data).toEqual({
        archived: [],
        memories: expect.arrayContaining([
          expect.objectContaining({
            content: "Prefers QA notes that mention database row checks.",
            kind: "preference",
            scope: "public",
          }),
          expect.objectContaining({
            content: "Deploy runbooks live in Notion.",
            kind: "knowledge",
            scope: "public",
          }),
        ]),
      });
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryEmbeddings)
          .orderBy(memorySqlSchema.juniorMemoryEmbeddings.memoryId),
      ).resolves.toEqual(
        expect.arrayContaining(
          rows.map((row) =>
            expect.objectContaining({
              dimensions: TEST_EMBEDDING_DIMENSIONS,
              memoryId: row.id,
              metric: "cosine",
              model: "test-embedding-model",
              provider: "test-embedding-provider",
            }),
          ),
        ),
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("emits an empty capture without storing memories", async () => {
    const fixture = await createMemoryFixture();

    try {
      const emitted: Parameters<MemoryTaskContext["events"]["emit"]>[0][] = [];
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          events: {
            async emit(event) {
              emitted.push(event);
            },
          },
          model: extractionModel([]).model,
        }),
      );

      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.data).toEqual({ archived: [], memories: [] });
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("does not extract Memory from Event Turns", async () => {
    const actor = { platform: "system", name: "event" } as const;
    await expect(
      processMemorySession(
        processSessionContext({
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                actor,
                actorUserId: undefined,
                actors: [actor],
                source: createEventSource({
                  eventKey: "event-1",
                  eventType: "issue.updated",
                  identifier: "PROJ-123",
                  namespace: "sentry",
                }),
              });
            },
          },
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("supersedes old preferences from passive completed-session extraction", async () => {
    const fixture = await createMemoryFixture();

    try {
      const store = createMemoryStore(
        memoryDb(fixture),
        slackContext({ channelId: "D123" }),
        { now: () => TEST_NOW_MS },
      );
      const oldMemory = await store.createMemory({
        content: "Prefers Python for automation scripts.",
        kind: "preference",
        idempotencyKey: "memory-test:passive-supersession-old",
      });
      const supersessionCalls: Parameters<PluginModel["completeObject"]>[0][] =
        [];
      const model: PluginModel = {
        async completeObject(input) {
          if (
            typeof input.prompt === "string" &&
            input.prompt.includes("<memory-adjudication-input>")
          ) {
            supersessionCalls.push(input);
            return {
              object: input.schema.parse({
                decision: "supersedes_old",
                duplicateId: null,
                supersededIds: [oldMemory.memory.id],
              }),
            };
          }
          return {
            object: input.schema.parse({
              contradictedMemories: [],
              memories: [
                {
                  canonicalFact: "Prefers TypeScript for automation scripts.",
                  expiresAtMs: null,
                  kind: "preference",
                  evidenceMessageIndices: [0],
                  statesChange: false,
                },
              ],
            }),
          };
        },
      };

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  instructionMessage(
                    "Actually, I prefer TypeScript for automation scripts.",
                  ),
                  {
                    type: "message",
                    role: "assistant",
                    text: "Noted.",
                  },
                ],
              });
            },
          },
        }),
      );

      expect(
        supersessionCalls.map((call) =>
          strictProviderSchemaProblems(call.schema),
        ),
      ).toEqual([[]]);

      const rows = await memoryDb(fixture)
        .select()
        .from(memorySqlSchema.juniorMemoryMemories)
        .orderBy(memorySqlSchema.juniorMemoryMemories.createdAtMs);
      const newMemory = rows.find((row) => row.content.includes("TypeScript"));
      expect(newMemory).toBeDefined();
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: oldMemory.memory.id,
            supersededAtMs: expect.any(Number),
            supersededById: newMemory!.id,
          }),
          expect.objectContaining({
            content: "Prefers TypeScript for automation scripts.",
            scope: "public",
            supersededAtMs: null,
            supersededById: null,
          }),
        ]),
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("stores extracted conversation memories from completed sessions with tool results", async () => {
    const fixture = await createMemoryFixture();

    try {
      const model: PluginModel = {
        async completeObject(input) {
          if (
            typeof input.prompt !== "string" ||
            !input.prompt.includes("queryAnalyticsCatalog") ||
            !input.prompt.includes(
              "The modeled warehouse cohort table is the source of truth for signup funnel analysis.",
            )
          ) {
            return { object: input.schema.parse({ memories: [] }) };
          }
          return {
            object: input.schema.parse({
              contradictedMemories: [],
              memories: [
                {
                  canonicalFact:
                    "Signup funnel analysis should use the modeled warehouse cohort table.",
                  expiresAtMs: null,
                  kind: "procedure",
                  evidenceMessageIndices: [1],
                  statesChange: false,
                },
              ],
            }),
          };
        },
      };

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  {
                    type: "message",
                    role: "user",
                    text: "Where should signup funnel analysis come from?",
                  },
                  {
                    type: "toolResult",
                    toolName: "queryAnalyticsCatalog",
                    isError: false,
                    text: "The modeled warehouse cohort table is the source of truth for signup funnel analysis.",
                  },
                  {
                    type: "message",
                    role: "assistant",
                    text: "Use the modeled warehouse cohort table.",
                  },
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content:
            "Signup funnel analysis should use the modeled warehouse cohort table.",
          scope: "public",
          subjectType: "conversation",
          kind: "procedure",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("reuses cached extraction output across task retries", async () => {
    const fixture = await createMemoryFixture();

    try {
      const state = createMemoryState();
      const emitted: Parameters<MemoryTaskContext["events"]["emit"]>[0][] = [];
      const { model } = extractionModel([
        {
          content: "Prefers retry-safe memory extraction.",
          kind: "preference",
        },
      ]);
      const run = {
        async load() {
          return completedRun({
            transcript: [
              instructionMessage("I prefer retry-safe memory extraction."),
            ],
          });
        },
      };

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          events: {
            async emit(event) {
              emitted.push(event);
            },
          },
          model,
          run,
          state,
        }),
      );
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          events: {
            async emit(event) {
              emitted.push(event);
            },
          },
          model: {
            async completeObject() {
              throw new Error("model should not run on cached retry");
            },
          },
          run,
          state,
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Prefers retry-safe memory extraction.",
          scope: "public",
          kind: "preference",
        }),
      ]);
      expect(emitted).toHaveLength(2);
      expect(emitted[1]?.data).toEqual(emitted[0]?.data);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("re-extracts when cached extraction output predates evidence citations", async () => {
    const fixture = await createMemoryFixture();

    try {
      const state = createMemoryState();
      await state.set("memory-extraction:stale-cache-task", [
        {
          content: "Stale cache content should not be stored.",
          expiresAtMs: null,
          kind: "knowledge",
        },
      ]);
      const { calls, model } = extractionModel([
        {
          content: "Fresh extraction content is stored.",
          kind: "knowledge",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          id: "stale-cache-task",
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  instructionMessage("Fresh extraction content is stored."),
                ],
              });
            },
          },
          state,
        }),
      );

      expect(
        calls.map((call) => strictProviderSchemaProblems(call.schema)),
      ).toEqual([[]]);
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Fresh extraction content is stored.",
          scope: "public",
          kind: "knowledge",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("keeps passive extraction idempotency distinct by memory kind", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          content: "Memory classification compatibility is important.",
          kind: "procedure",
        },
        {
          content: "Memory classification compatibility is important.",
          kind: "knowledge",
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  instructionMessage(
                    "Memory classification compatibility is important.",
                  ),
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .orderBy(memorySqlSchema.juniorMemoryMemories.kind),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Memory classification compatibility is important.",
          kind: "knowledge",
        }),
        expect.objectContaining({
          content: "Memory classification compatibility is important.",
          kind: "procedure",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("skips passive extraction for successful memory mutation tool turns", async () => {
    const fixture = await createMemoryFixture();

    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  {
                    type: "message",
                    role: "user",
                    text: "Remember that I prefer duplicate memory avoidance.",
                  },
                  {
                    type: "toolResult",
                    toolName: "createMemory",
                    isError: false,
                    text: "Memory saved.",
                  },
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("re-emits captured memories when a task retry finds its idempotent writes", async () => {
    const fixture = await createMemoryFixture();
    try {
      const emitted: Parameters<MemoryTaskContext["events"]["emit"]>[0][] = [];
      const context = processSessionContext({
        db: memoryDb(fixture),
        events: {
          async emit(event) {
            emitted.push(event);
          },
        },
        model: extractionModel([
          {
            kind: "preference",
            content: "Prefers retry-safe memory transcript events.",
          },
        ]).model,
        run: {
          async load() {
            return completedRun({
              transcript: [
                instructionMessage(
                  "I prefer retry-safe memory transcript events.",
                ),
              ],
            });
          },
        },
      });

      await processMemorySession(context);
      await processMemorySession(context);

      expect(emitted).toHaveLength(2);
      expect(emitted[1]?.data).toEqual(emitted[0]?.data);
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toHaveLength(1);
    } finally {
      await fixture.close();
    }
  });

  it("keeps captured event data stable when retries include an exact duplicate", async () => {
    const fixture = await createMemoryFixture();
    try {
      const duplicateContent = "Deployment runbooks live in Notion.";
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => TEST_NOW_MS,
      });
      await store.createConversationMemory({
        content: duplicateContent,
        idempotencyKey: "memory-test:existing-conversation-fact",
        kind: "knowledge",
      });
      const emitted: Parameters<MemoryTaskContext["events"]["emit"]>[0][] = [];
      let failFirstEmit = true;
      const context = processSessionContext({
        db: memoryDb(fixture),
        events: {
          async emit(event) {
            emitted.push(event);
            if (failFirstEmit) {
              failFirstEmit = false;
              throw new Error("event append failed");
            }
          },
        },
        model: extractionModel([
          {
            kind: "preference",
            content: "Prefers stable memory event retries.",
          },
          {
            kind: "knowledge",
            content: duplicateContent,
          },
        ]).model,
        run: {
          async load() {
            return completedRun({
              transcript: [
                instructionMessage(
                  `I prefer stable memory event retries. ${duplicateContent}`,
                ),
              ],
            });
          },
        },
      });

      await expect(processMemorySession(context)).rejects.toThrow(
        "event append failed",
      );
      await processMemorySession(context);

      expect(emitted).toHaveLength(2);
      expect(emitted[1]?.data).toEqual(emitted[0]?.data);
      expect(emitted[0]?.data).toMatchObject({
        memories: [
          expect.objectContaining({
            content: "Prefers stable memory event retries.",
            kind: "preference",
          }),
        ],
      });
    } finally {
      await fixture.close();
    }
  });

  it("emits only the final active preference after same-batch supersession", async () => {
    const fixture = await createMemoryFixture();
    try {
      const firstContent = "Prefers Python for automation scripts.";
      const finalContent = "Prefers TypeScript for automation scripts.";
      const emitted: Parameters<MemoryTaskContext["events"]["emit"]>[0][] = [];
      let failFirstEmit = true;
      const model: PluginModel = {
        async completeObject(input) {
          if (
            typeof input.prompt === "string" &&
            input.prompt.includes("<memory-adjudication-input>")
          ) {
            const existingJson =
              /<existing-memories>\n(.+)\n<\/existing-memories>/s.exec(
                input.prompt,
              )?.[1];
            const existing = existingJson
              ? (JSON.parse(existingJson) as Array<{ id: string }>)
              : [];
            const [existingMemory] = existing;
            if (!existingMemory) {
              return {
                object: input.schema.parse({
                  decision: "distinct",
                  duplicateId: null,
                  supersededIds: null,
                }),
              };
            }
            return {
              object: input.schema.parse({
                decision: "supersedes_old",
                duplicateId: null,
                supersededIds: [existingMemory.id],
              }),
            };
          }
          return {
            object: input.schema.parse({
              contradictedMemories: [],
              memories: [
                {
                  canonicalFact: firstContent,
                  expiresAtMs: null,
                  kind: "preference",
                  evidenceMessageIndices: [0],
                  statesChange: false,
                },
                {
                  canonicalFact: finalContent,
                  expiresAtMs: null,
                  kind: "preference",
                  evidenceMessageIndices: [0],
                  statesChange: false,
                },
              ],
            }),
          };
        },
      };
      const context = processSessionContext({
        db: memoryDb(fixture),
        events: {
          async emit(event) {
            emitted.push(event);
            if (failFirstEmit) {
              failFirstEmit = false;
              throw new Error("event append failed");
            }
          },
        },
        model,
        run: {
          async load() {
            return completedRun({
              transcript: [
                instructionMessage(
                  "I first preferred Python, but now I prefer TypeScript for automation scripts.",
                ),
              ],
            });
          },
        },
      });

      await expect(processMemorySession(context)).rejects.toThrow(
        "event append failed",
      );
      await processMemorySession(context);

      expect(emitted).toHaveLength(2);
      expect(emitted[1]?.data).toEqual(emitted[0]?.data);
      expect(emitted[0]?.data).toMatchObject({
        memories: [
          expect.objectContaining({
            content: finalContent,
          }),
        ],
      });
    } finally {
      await fixture.close();
    }
  });

  it("skips passive extraction for memory recall tool turns", async () => {
    const fixture = await createMemoryFixture();
    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  {
                    type: "message",
                    role: "user",
                    text: "I prefer recall turns to still learn durable facts.",
                  },
                  {
                    type: "toolResult",
                    toolName: "searchMemories",
                    isError: false,
                    text: "No matching memories found.",
                  },
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("skips passive extraction in a private Slack Conversation", async () => {
    const fixture = await createMemoryFixture();
    const privateContext = slackContext({ channelId: "D123" });

    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                actorUserId: privateContext.userId,
                conversationId: privateContext.conversationId,
                destination: slackDestination(privateContext),
                locationId: privateContext.locationId,
                transcript: [
                  instructionMessage(
                    "I prefer private Slack memory.",
                    privateContext.actor,
                  ),
                ],
                actor: privateContext.actor,
                actors: [privateContext.actor],
                source: privateContext.source,
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("stores actor memories from public web completed sessions", async () => {
    const fixture = await createMemoryFixture();
    const { model } = extractionModel([
      {
        kind: "preference",
        content: "Prefers short dashboard answers.",
      },
    ]);
    const runtime = apiContext({
      conversationId: "local:web:memory-public-dashboard",
      email: "dashboard@example.com",
      visibility: "public",
    });

    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                actorUserId: runtime.userId,
                conversationId: runtime.conversationId,
                destination: {
                  platform: "local",
                  conversationId: runtime.conversationId,
                },
                transcript: [
                  instructionMessage(
                    "I prefer short dashboard answers.",
                    runtime.actor,
                  ),
                ],
                actor: runtime.actor,
                actors: [runtime.actor],
                source: runtime.source,
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toMatchObject([
        {
          content: "Prefers short dashboard answers.",
          scope: "public",
          scopeKey: "public",
          sourceKey: runtime.conversationId,
          sourcePlatform: "web",
          subjectKey: runtime.userId,
          kind: "preference",
        },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("skips passive extraction for Slack sessions without a message key", async () => {
    const fixture = await createMemoryFixture();
    const runtime = slackContext();

    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                conversationId: "slack:C123:missing-message-key",
                destination: slackDestination(runtime),
                transcript: [
                  {
                    type: "message",
                    role: "user",
                    text: "I prefer Slack message key validation.",
                  },
                ],
                actor: runtime.actor,
                source: createSlackSource({
                  teamId: runtime.source.teamId,
                  channelId: runtime.source.channelId,

                  visibility: "private",
                }),
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("skips passive extraction for local completed sessions", async () => {
    const fixture = await createMemoryFixture();
    const runtime = localContext();

    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                actorUserId: runtime.userId,
                conversationId: runtime.conversationId,
                destination: {
                  platform: "local",
                  conversationId: runtime.conversationId,
                },
                transcript: [
                  instructionMessage(
                    "I prefer local passive memory QA.",
                    runtime.actor,
                  ),
                ],
                actor: runtime.actor,
                actors: [runtime.actor],
                runId: "local-turn-1",
                source: runtime.source,
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("stores Slack conversation memories for system runs", async () => {
    const fixture = await createMemoryFixture();
    const actor = { platform: "system" as const, name: "scheduler" };
    const { model } = extractionModel([
      {
        kind: "preference",
        content: "Prefers concise deployment notes.",
      },
      {
        kind: "knowledge",
        content: "Production deploys require a release marker.",
      },
    ]);
    const runtime = slackContext();

    try {
      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                conversationId: runtime.conversationId,
                destination: slackDestination(runtime),
                actor,
                actors: [actor],
                transcript: [
                  instructionMessage(
                    "I prefer concise deployment notes. Production deploys require a release marker.",
                    actor,
                  ),
                ],
                source: runtime.source,
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Production deploys require a release marker.",
          scope: "public",
          sourcePlatform: "slack",
          subjectType: "conversation",
          kind: "knowledge",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("stores a personal preference when every cited entry is a run-actor instruction", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          kind: "preference",
          content: "Prefers concise standup notes.",
          evidenceMessageIndices: [0, 1],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  instructionMessage("I prefer concise standup notes."),
                  instructionMessage("Keep standup notes short."),
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Prefers concise standup notes.",
          scope: "public",
          kind: "preference",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("drops a cached passive preference when the completed run has multiple actors", async () => {
    const fixture = await createMemoryFixture();

    try {
      const state = createMemoryState();
      const secondActor: Actor = {
        platform: "slack",
        teamId: "T123",
        userId: "U456",
      };
      // Seed the extraction cache with a preference proposed before the
      // multi-actor gate existed. The routing gate must still drop it on replay.
      await state.set("memory-extraction:multi-actor-task", [
        {
          content: "Prefers concise standup notes.",
          expiresAtMs: null,
          kind: "preference",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          id: "multi-actor-task",
          model: throwingExtractionModel,
          run: {
            async load() {
              return completedRun({
                actors: [defaultInstructionActor, secondActor],
                transcript: [
                  instructionMessage("I prefer concise standup notes."),
                ],
              });
            },
          },
          state,
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("drops a passive preference when the completed run has no attributed actors", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          kind: "preference",
          content: "Prefers weekly digests.",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                actors: [],
                transcript: [instructionMessage("I prefer weekly digests.")],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("drops a passive preference when a cited entry is context authority", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          kind: "preference",
          content: "Prefers dark mode dashboards.",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  contextMessage("Someone in the channel likes dark mode."),
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("drops a passive preference when a cited entry lacks provenance", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          kind: "preference",
          content: "Prefers weekly digests.",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [
                  {
                    type: "message",
                    role: "user",
                    text: "I prefer weekly digests.",
                  },
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("stores conversation knowledge cited to a context-authority message", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          kind: "knowledge",
          content: "Deploy runbooks live in Notion.",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [contextMessage("Deploy runbooks live in Notion.")],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Deploy runbooks live in Notion.",
          scope: "public",
          subjectType: "conversation",
          kind: "knowledge",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("stores conversation knowledge cited to a non-run-actor instruction message", async () => {
    const fixture = await createMemoryFixture();

    try {
      const runtime = slackContext({ userId: "U_ALICE" });
      const bob = {
        platform: "slack" as const,
        teamId: runtime.source.teamId,
        userId: "U_BOB",
        userName: "bob",
      };
      const { model } = extractionModel([
        {
          kind: "knowledge",
          content: "Deploy runbooks live in Notion.",
          evidenceMessageIndices: [0],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                actor: runtime.actor,
                conversationId: runtime.conversationId,
                destination: slackDestination(runtime),
                source: runtime.source,
                transcript: [
                  nonRunActorInstructionMessage(
                    "Bob said deploy runbooks live in Notion.",
                    bob,
                  ),
                ],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Deploy runbooks live in Notion.",
          scope: "public",
          subjectType: "conversation",
          kind: "knowledge",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("drops an extracted memory that cites an out-of-range transcript index", async () => {
    const fixture = await createMemoryFixture();

    try {
      const { model } = extractionModel([
        {
          kind: "preference",
          content: "Prefers monospaced fonts.",
          evidenceMessageIndices: [5],
        },
      ]);

      await processMemorySession(
        processSessionContext({
          db: memoryDb(fixture),
          model,
          run: {
            async load() {
              return completedRun({
                transcript: [instructionMessage("I prefer monospaced fonts.")],
              });
            },
          },
        }),
      );

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryMemories),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("persists, recalls, and archives only public memories", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const publicStore = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
      });
      const publicMemory = await publicStore.createConversationMemory({
        content: "Deploy runbooks live in Notion.",
        kind: "knowledge",
        idempotencyKey: "memory-test:public",
      });
      nowMs += 1;
      const privateContext = slackContext({ channelId: "D123" });
      const legacyPrivate = await insertLegacyPrivateMemory(
        fixture,
        privateContext.userId,
      );
      const privateStore = createMemoryStore(
        memoryDb(fixture),
        privateContext,
        { now: () => nowMs },
      );

      expect(publicMemory.memory).toMatchObject({
        conversationId: slackContext().conversationId,
        scope: "public",
        subjectType: "conversation",
      });
      await expect(privateStore.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: publicMemory.memory.id }),
      ]);
      await expect(
        privateStore.searchMemories({ query: "terse summaries" }),
      ).resolves.toEqual([]);
      await expect(
        privateStore.archiveMemory({ id: legacyPrivate }),
      ).rejects.toThrow("Memory was not found in the current context.");

      nowMs += 1;
      const archived = await privateStore.archiveMemory({
        id: publicMemory.memory.id.slice(0, 12),
      });
      expect(archived).toMatchObject({
        id: publicMemory.memory.id,
        archivedAtMs: nowMs,
      });
      await expect(publicStore.listMemories({})).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("serves only public memory through REST", async () => {
    const fixture = await createMemoryFixture();
    const now = vi.spyOn(Date, "now").mockReturnValue(TEST_NOW_MS);

    try {
      const firstContext = slackContext({ teamId: "T123", userId: "U123" });
      const secondContext = slackContext({ teamId: "T456", userId: "U456" });
      const firstStore = createMemoryStore(memoryDb(fixture), firstContext, {
        now: () => TEST_NOW_MS,
      });
      const secondStore = createMemoryStore(memoryDb(fixture), secondContext, {
        now: () => TEST_NOW_MS + 1,
      });
      const first = await firstStore.createMemory({
        content: "Prefers concise release notes.",
        idempotencyKey: "tool:api:first",
        kind: "preference",
      });
      const second = await secondStore.createMemory({
        content: "Deploy runbooks live in Notion.",
        idempotencyKey: "session:api:second",
        kind: "knowledge",
      });
      // Stored private rows, of another User and of the viewer, stay hidden.
      const hiddenId = await insertLegacyPrivateMemory(
        fixture,
        "user:T999:U999",
      );
      const privateId = await insertLegacyPrivateMemory(fixture, "api-viewer");
      const publicMemory = await firstStore.createConversationMemory({
        content: "Public workspace memory.",
        idempotencyKey: "session:api:public",
        kind: "knowledge",
      });
      const api = createMemoryApi({
        conversationEvents: {
          async list({ conversationId, eventName }) {
            if (conversationId === "missing") return undefined;
            if (eventName === "memories_recalled") {
              return [
                {
                  content: { memories: [privateId] },
                  createdAt: "2026-07-28T12:02:00.000Z",
                  seq: 11,
                  version: 1,
                },
                {
                  content: { memories: [hiddenId] },
                  createdAt: "2026-07-28T12:00:30.000Z",
                  seq: 7,
                  turnId: "turn-2",
                  version: 1,
                },
                {
                  content: {
                    memories: [publicMemory.memory.id, hiddenId],
                  },
                  createdAt: "2026-07-28T11:59:00.000Z",
                  seq: 3,
                  turnId: "turn-1",
                  version: 1,
                },
              ];
            }
            expect(eventName).toBe("memories_captured");
            return [
              {
                content: {
                  memories: [
                    {
                      content: "Use pnpm.",
                      id: "captured-memory",
                      kind: "procedure",
                      observedAtMs: TEST_NOW_MS,
                      scope: "public",
                    },
                    {
                      content: "Hidden viewer memory.",
                      id: hiddenId,
                      kind: "knowledge",
                      observedAtMs: TEST_NOW_MS,
                      scope: "private",
                    },
                  ],
                },
                createdAt: "2026-07-28T12:01:00.000Z",
                seq: 9,
                turnId: "turn-2",
                version: 2,
              },
              {
                content: {
                  memories: [
                    {
                      content: "Use pnpm.",
                      id: "captured-memory",
                      kind: "procedure",
                      observedAtMs: TEST_NOW_MS,
                      scope: "public",
                    },
                  ],
                },
                createdAt: "2026-07-28T12:00:00.000Z",
                seq: 5,
                turnId: "turn-1",
                version: 2,
              },
            ];
          },
        },
        db: memoryDb(fixture),
        eventStats: {
          async costsByDay({ days, eventName }) {
            const start = Date.parse("2026-04-30T00:00:00.000Z");
            const last = DASHBOARD_DAY_COSTS[eventName];
            return Array.from({ length: days }, (_, index) => ({
              costUsd: index === days - 1 ? (last?.costUsd ?? 0) : 0,
              date: new Date(start + index * 24 * 60 * 60 * 1_000)
                .toISOString()
                .slice(0, 10),
              events: index === days - 1 ? (last?.events ?? 0) : 0,
            }));
          },
          async costsByHour({ eventName, hours = 24 }) {
            const end = new Date();
            end.setUTCMinutes(0, 0, 0);
            const startMs = end.getTime() - (hours - 1) * 60 * 60 * 1_000;
            const last = DASHBOARD_HOUR_COSTS[eventName];
            return Array.from({ length: hours }, (_, index) => ({
              costUsd: index === hours - 1 ? (last?.costUsd ?? 0) : 0,
              date: new Date(startMs + index * 60 * 60 * 1_000)
                .toISOString()
                .slice(0, 13),
              events: index === hours - 1 ? (last?.events ?? 0) : 0,
            }));
          },
        },
        users: {
          async resolve(email) {
            return { email, id: "api-viewer", identities: [] };
          },
        },
      });
      const requestContext = pluginApiRouteRequestContextSchema.parse({
        auth: {
          user: {
            email: "person@example.com",
            emailVerified: true,
            isAdmin: false,
          },
        },
        pluginName: "memory",
      });

      const unknownRouteResponse = await api.fetch(
        new Request("http://localhost/unknown"),
        requestContext,
      );
      expect(unknownRouteResponse.status).toBe(404);
      const conversationResponse = await api.fetch(
        new Request("http://localhost/conversations/conversation-1/memories"),
        requestContext,
      );
      expect(conversationResponse.status).toBe(200);
      expect(
        conversationMemoryListResponseSchema.parse(
          await conversationResponse.json(),
        ),
      ).toEqual({
        // The viewer cannot read private rows in the store, so a recall drops
        // them even though a capture snapshot has one, and a recall with only
        // private memories drops out.
        events: [
          {
            memoryIds: [publicMemory.memory.id],
            seq: 3,
            source: "recalled",
            turnId: "turn-1",
          },
          {
            memoryIds: ["captured-memory"],
            seq: 5,
            source: "captured",
            turnId: "turn-1",
          },
          {
            memoryIds: ["captured-memory", hiddenId],
            seq: 9,
            source: "captured",
            turnId: "turn-2",
          },
        ],
        memories: expect.arrayContaining([
          { content: "Use pnpm.", id: "captured-memory", visibility: "public" },
          {
            content: "Hidden viewer memory.",
            id: hiddenId,
            visibility: "private",
          },
          {
            content: "Public workspace memory.",
            id: publicMemory.memory.id,
            visibility: "public",
          },
        ]),
      });
      // A read again with the token of an unchanged list comes back empty.
      const conversationReadAgain = await api.fetch(
        new Request("http://localhost/conversations/conversation-1/memories", {
          headers: {
            [CONTENT_VERSION_HEADER]: conversationResponse.headers.get(
              CONTENT_VERSION_HEADER,
            )!,
          },
        }),
        requestContext,
      );
      expect(conversationReadAgain.status).toBe(304);
      expect(await conversationReadAgain.text()).toBe("");
      const missingConversationResponse = await api.fetch(
        new Request("http://localhost/conversations/missing/memories"),
        requestContext,
      );
      expect(missingConversationResponse.status).toBe(404);
      const invalidMethodResponse = await api.fetch(
        new Request("http://localhost/memories", { method: "POST" }),
        requestContext,
      );
      expect(invalidMethodResponse.status).toBe(405);
      const firstPageResponse = await api.fetch(
        new Request("http://localhost/memories?limit=2"),
        requestContext,
      );
      expect(firstPageResponse.status).toBe(200);
      const firstPage = memoryListResponseSchema.parse(
        await firstPageResponse.json(),
      );
      expect(firstPage.memories).toEqual([
        expect.objectContaining({
          content: "Deploy runbooks live in Notion.",
          id: second.memory.id,
        }),
        expect.objectContaining({
          id: expect.stringMatching(
            new RegExp(`^(${first.memory.id}|${publicMemory.memory.id})$`),
          ),
        }),
      ]);
      expect(firstPage.nextCursor).toEqual(expect.any(String));

      const secondPageResponse = await api.fetch(
        new Request(
          `http://localhost/memories?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
        ),
        requestContext,
      );
      expect(secondPageResponse.status).toBe(200);
      expect(
        memoryListResponseSchema.parse(await secondPageResponse.json()),
      ).toEqual({
        memories: [
          expect.objectContaining({
            id: expect.stringMatching(
              new RegExp(`^(${first.memory.id}|${publicMemory.memory.id})$`),
            ),
          }),
        ],
      });

      const mismatchedCursorResponse = await api.fetch(
        new Request(
          `http://localhost/memories?q=runbooks&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
        ),
        requestContext,
      );
      expect(mismatchedCursorResponse.status).toBe(400);

      const searchResponse = await api.fetch(
        new Request("http://localhost/memories?q=runbooks"),
        requestContext,
      );
      expect(searchResponse.status).toBe(200);
      expect(
        memoryListResponseSchema.parse(await searchResponse.json()).memories,
      ).toEqual([expect.objectContaining({ id: second.memory.id })]);

      const detailResponse = await api.fetch(
        new Request(`http://localhost/memories/${first.memory.id}`),
        requestContext,
      );
      expect(detailResponse.status).toBe(200);
      expect(memoryApiSchema.parse(await detailResponse.json())).toMatchObject({
        content: "Prefers concise release notes.",
        id: first.memory.id,
      });

      const publicDetailResponse = await api.fetch(
        new Request(`http://localhost/memories/${publicMemory.memory.id}`),
        requestContext,
      );
      expect(publicDetailResponse.status).toBe(200);
      expect(
        memoryApiSchema.parse(await publicDetailResponse.json()),
      ).toMatchObject({
        content: "Public workspace memory.",
        id: publicMemory.memory.id,
      });

      const dashboardResponse = await api.fetch(
        new Request("http://localhost/dashboard"),
        requestContext,
      );
      expect(dashboardResponse.status).toBe(200);
      const dashboard = memoryDashboardResponseSchema.parse(
        await dashboardResponse.json(),
      );
      expect(dashboard.stats).toMatchObject({
        active: 3,
        automatic: 2,
        explicit: 1,
        knowledge: 2,
        preference: 1,
        procedure: 0,
      });
      expect(dashboard.days).toHaveLength(90);
      expect(dashboard.hours).toHaveLength(7 * 24);
      // Cost adds legacy event cost and Junior's model cost events. Counts
      // come from memory events only.
      expect(dashboard.extractionDays.at(-1)).toEqual({
        costUsd: 0.0052,
        date: "2026-07-28",
        events: 1,
      });
      expect(dashboard.extractionHours).toHaveLength(7 * 24);
      expect(dashboard.extractionHours?.at(-1)).toMatchObject({
        costUsd: 0.002,
        events: 1,
      });
      expect(dashboard.recallDays.at(-1)).toEqual({
        costUsd: 0.0015,
        date: "2026-07-28",
        events: 3,
      });
      expect(dashboard.recallHours).toHaveLength(7 * 24);
      expect(dashboard.recallHours?.at(-1)).toMatchObject({
        costUsd: 0.0005,
        events: 1,
      });
      expect(dashboard.days.find((day) => day.date === "2026-06-19")).toEqual({
        count: 3,
        date: "2026-06-19",
      });

      const privateDeleteResponse = await api.fetch(
        new Request(`http://localhost/memories/${privateId}`, {
          method: "DELETE",
        }),
        requestContext,
      );
      expect(privateDeleteResponse.status).toBe(404);

      const publicDeleteResponse = await api.fetch(
        new Request(`http://localhost/memories/${publicMemory.memory.id}`, {
          method: "DELETE",
        }),
        requestContext,
      );
      expect(publicDeleteResponse.status).toBe(204);

      // `second` is a public-channel memory (default "C123" test channel),
      // so it is visible and archivable like any other public memory.
      const deleteResponse = await api.fetch(
        new Request(`http://localhost/memories/${second.memory.id}`, {
          method: "DELETE",
        }),
        requestContext,
      );
      expect(deleteResponse.status).toBe(204);

      const hiddenDeleteResponse = await api.fetch(
        new Request(`http://localhost/memories/${hiddenId}`, {
          method: "DELETE",
        }),
        requestContext,
      );
      expect(hiddenDeleteResponse.status).toBe(404);

      // Archived public memory is listed apart, and deleting its archive
      // restores it.
      const archivedResponse = await api.fetch(
        new Request("http://localhost/memories?archived=true"),
        requestContext,
      );
      const archived = memoryListResponseSchema.parse(
        await archivedResponse.json(),
      ).memories;
      expect(archived.map((memory) => memory.id).sort()).toEqual(
        [publicMemory.memory.id, second.memory.id].sort(),
      );
      expect(archived).toContainEqual(
        expect.objectContaining({
          archiveReason: "user_removed",
          archivedAt: new Date(TEST_NOW_MS).toISOString(),
          id: publicMemory.memory.id,
        }),
      );
      const archivedDetailResponse = await api.fetch(
        new Request(
          `http://localhost/memories/${publicMemory.memory.id}?archived=true`,
        ),
        requestContext,
      );
      expect(
        memoryApiSchema.parse(await archivedDetailResponse.json()),
      ).toMatchObject({ archiveReason: "user_removed" });
      const restorePatch = (id: string, body: unknown) =>
        api.fetch(
          new Request(`http://localhost/memories/${id}`, {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
            method: "PATCH",
          }),
          requestContext,
        );
      const invalidPatch = await restorePatch(publicMemory.memory.id, {
        archived: "no",
      });
      expect(invalidPatch.status).toBe(400);
      const restoreResponse = await restorePatch(publicMemory.memory.id, {
        archived: false,
      });
      expect(restoreResponse.status).toBe(200);
      expect(memoryApiSchema.parse(await restoreResponse.json())).toEqual(
        expect.not.objectContaining({ archivedAt: expect.anything() }),
      );
      // The heartbeat writes the vectors that archive deleted.
      await reembedMemories({
        batchSize: 10,
        db: memoryDb(fixture),
        embedder: createTestEmbedder(),
      });
      await expect(
        memoryDb(fixture)
          .select({ memoryId: memorySqlSchema.juniorMemoryEmbeddings.memoryId })
          .from(memorySqlSchema.juniorMemoryEmbeddings)
          .where(
            eq(
              memorySqlSchema.juniorMemoryEmbeddings.memoryId,
              publicMemory.memory.id,
            ),
          ),
      ).resolves.toHaveLength(1);
      for (const id of [publicMemory.memory.id, hiddenId]) {
        const missingRestore = await restorePatch(id, { archived: false });
        expect(missingRestore.status).toBe(404);
      }

      // A write that reuses an archived memory's write key keeps it archived.
      await expect(
        firstStore.createConversationMemory({
          content: "Deploy runbooks live in Confluence.",
          idempotencyKey: "session:api:second",
          kind: "knowledge",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: second.memory.id },
      });
      // An active memory written before archived write keys stayed retired
      // can still hold the key.
      const holder = await firstStore.createConversationMemory({
        content: "Deploy runbooks live in Confluence.",
        idempotencyKey: "session:api:holder",
        kind: "knowledge",
      });
      await fixture.execute(`
UPDATE junior_memory_memories
SET idempotency_key = 'session:api:second'
WHERE id = '${holder.memory.id}'
`);
      const conflictResponse = await restorePatch(second.memory.id, {
        archived: false,
      });
      expect(conflictResponse.status).toBe(409);
    } finally {
      now.mockRestore();
      await fixture.close();
    }
  }, 15_000);

  it("exposes scoped search and explicit show through the plugin CLI command", async () => {
    const fixture = await createMemoryFixture();

    try {
      const context = localContext({ userId: "cli-user" });
      const store = createMemoryStore(memoryDb(fixture), context, {
        now: () => TEST_NOW_MS,
      });
      const created = await store.createMemory({
        content: "Prefers CLI memory QA with scoped search.",
        kind: "preference",
        idempotencyKey: "memory-test:cli-search",
      });
      const expired = await store.createMemory({
        content: "Prefers expired CLI memory rows to stay hidden.",
        kind: "preference",
        expiresAtMs: Date.now() - 1,
        idempotencyKey: "memory-test:cli-search-expired",
      });
      const superseded = await store.createMemory({
        content: "Prefers superseded CLI memory rows to stay hidden.",
        kind: "preference",
        idempotencyKey: "memory-test:cli-search-superseded",
      });
      await fixture.execute(
        `
UPDATE junior_memory_memories
SET superseded_at_ms = ${TEST_NOW_MS + 1}
WHERE id = '${superseded.memory.id}'
`,
      );

      const missingScope = await runMemoryCli(fixture, ["search", "memory"]);
      expect(missingScope).toMatchObject({
        exitCode: 1,
        stdout: "",
      });
      expect(missingScope.stderr).toContain("Usage: memory search");
      expect(missingScope.stderr).toContain(
        "error: required option '--scope <scope>' not specified",
      );

      const invalidLimit = await runMemoryCli(fixture, [
        "search",
        "memory",
        "--scope",
        "public",
        "--scope-key",
        "public",
        "--limit",
        "many",
      ]);
      expect(invalidLimit).toMatchObject({
        exitCode: 1,
        stdout: "",
      });
      expect(invalidLimit.stderr).toContain("Usage: memory search");
      expect(invalidLimit.stderr).toContain(
        "error: option '--limit <n>' argument 'many' is invalid. --limit must be a number",
      );

      const search = await runMemoryCli(fixture, [
        "search",
        "scoped search",
        "--scope",
        "public",
        "--scope-key",
        "public",
      ]);
      expect(search.exitCode).toBe(0);
      expect(search.stderr).toBe("");
      expect(search.stdout).toContain(`id=${created.memory.id}`);
      expect(search.stdout).not.toContain(
        "Prefers CLI memory QA with scoped search.",
      );
      expect(search.stdout).not.toContain("content=");

      const searchWithContent = await runMemoryCli(fixture, [
        "search",
        "scoped search",
        "--scope",
        "public",
        "--scope-key",
        "public",
        "--show-content",
      ]);
      expect(searchWithContent.exitCode).toBe(0);
      expect(searchWithContent.stderr).toBe("");
      expect(searchWithContent.stdout).toContain(`id=${created.memory.id}`);
      expect(searchWithContent.stdout).toContain(
        "content=Prefers CLI memory QA with scoped search.",
      );

      const scopedList = await runMemoryCli(fixture, [
        "search",
        "--scope",
        "public",
        "--scope-key",
        "public",
      ]);
      expect(scopedList.exitCode).toBe(0);
      expect(scopedList.stderr).toBe("");
      expect(scopedList.stdout).toContain(`id=${created.memory.id}`);
      expect(scopedList.stdout).not.toContain(`id=${expired.memory.id}`);
      expect(scopedList.stdout).not.toContain(`id=${superseded.memory.id}`);

      const show = await runMemoryCli(fixture, ["show", created.memory.id]);
      expect(show.exitCode).toBe(0);
      expect(show.stderr).toBe("");
      expect(show.stdout).toContain(`id=${created.memory.id}`);
      expect(show.stdout).toContain(
        "content=Prefers CLI memory QA with scoped search.",
      );

      const details = await runMemoryCli(fixture, [
        "details",
        created.memory.id,
      ]);
      expect(details.exitCode).toBe(1);
      expect(details.stderr).toContain("error: unknown command 'details'");
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("stores derived embeddings and uses vector recall before lexical fallback", async () => {
    const fixture = await createMemoryFixture();

    try {
      const reactMemory = "Uses React hooks for UI state.";
      const mangoMemory = "Favorite CLI QA snack is mango chips.";
      const embedder = createTestEmbedder({
        [reactMemory]: unitEmbedding(1),
        [mangoMemory]: unitEmbedding(2),
        "client rendering library": unitEmbedding(1),
      });
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => nowMs,
      });

      const react = await store.createMemory({
        content: reactMemory,
        kind: "preference",
        idempotencyKey: "memory-test:embedding-react",
      });
      nowMs += 1;
      await store.createMemory({
        content: mangoMemory,
        kind: "preference",
        idempotencyKey: "memory-test:embedding-mango",
      });

      const embeddingRows = await memoryDb(fixture)
        .select()
        .from(memorySqlSchema.juniorMemoryEmbeddings);
      expect(embeddingRows).toHaveLength(2);
      expect(embeddingRows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dimensions: TEST_EMBEDDING_DIMENSIONS,
            memoryId: react.memory.id,
            metric: "cosine",
            model: "test-embedding-model",
            provider: "test-embedding-provider",
          }),
        ]),
      );
      const results = await store.searchMemories({
        query: "client rendering library",
      });
      expect(results[0]).toEqual(
        expect.objectContaining({ id: react.memory.id }),
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("moves memory vectors to a new embedding model in the heartbeat", async () => {
    const fixture = await createMemoryFixture();

    try {
      const reactMemory = "Uses React hooks for UI state.";
      const mangoMemory = "Favorite CLI QA snack is mango chips.";
      const oldMemory = "Prefers superseded memories to keep old vectors.";
      const expiredMemory = "Prefers expired memories to keep old vectors.";
      const legacyMemory =
        "Prefers memories of the last release to embed once.";
      const query = "client rendering library";
      const oldStore = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder: createTestEmbedder({
          [reactMemory]: unitEmbedding(1),
          [mangoMemory]: unitEmbedding(2),
          [oldMemory]: unitEmbedding(3),
          [expiredMemory]: unitEmbedding(4),
        }),
        now: () => TEST_NOW_MS,
      });
      const react = await oldStore.createMemory({
        content: reactMemory,
        kind: "preference",
        idempotencyKey: "memory-test:reembed-react",
      });
      const mango = await oldStore.createMemory({
        content: mangoMemory,
        kind: "preference",
        idempotencyKey: "memory-test:reembed-mango",
      });
      const superseded = await oldStore.createMemory({
        content: oldMemory,
        kind: "preference",
        idempotencyKey: "memory-test:reembed-superseded",
      });
      const expired = await oldStore.createMemory({
        content: expiredMemory,
        kind: "preference",
        idempotencyKey: "memory-test:reembed-expired",
      });
      await fixture.execute(`
UPDATE junior_memory_memories
SET superseded_at_ms = ${TEST_NOW_MS + 1}
WHERE id = '${superseded.memory.id}'
`);
      await fixture.execute(`
UPDATE junior_memory_memories
SET expires_at_ms = ${TEST_NOW_MS + 1}
WHERE id = '${expired.memory.id}'
`);

      const newEmbedder = createTestEmbedder(
        {
          [reactMemory]: unitEmbedding(1, 1024),
          [mangoMemory]: unitEmbedding(2, 1024),
          [legacyMemory]: unitEmbedding(3, 1024),
          [query]: unitEmbedding(1, 1024),
        },
        { dimensions: 1024, model: "new-model" },
      );
      const state = createPluginState("memory", createMemoryStateAdapter());
      const heartbeatContext = memoryHeartbeatContext({
        embedder: newEmbedder,
        fixture,
        nowMs: TEST_NOW_MS,
        state,
      });
      await createMemoryRegistration().hooks!.heartbeat!(heartbeatContext);
      expect(newEmbedder.inputTypes).toEqual(["document"]);
      expect(newEmbedder.calls.map((texts) => [...texts].sort())).toEqual([
        [mangoMemory, reactMemory].sort(),
      ]);

      const rows = await memoryDb(fixture)
        .select()
        .from(memorySqlSchema.juniorMemoryEmbeddings);
      expect(
        rows
          .map((row) => `${row.memoryId}:${row.model}:${row.dimensions}`)
          .sort(),
      ).toEqual(
        [
          `${react.memory.id}:test-embedding-model:1536`,
          `${react.memory.id}:new-model:1024`,
          `${mango.memory.id}:test-embedding-model:1536`,
          `${mango.memory.id}:new-model:1024`,
          `${superseded.memory.id}:test-embedding-model:1536`,
          `${expired.memory.id}:test-embedding-model:1536`,
        ].sort(),
      );

      const newStore = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder: newEmbedder,
        now: () => TEST_NOW_MS,
      });
      const [top] = await newStore.searchMemories({ query });
      expect(top).toEqual(expect.objectContaining({ id: react.memory.id }));
      expect(newEmbedder.inputTypes.at(-1)).toBe("query");

      // A rerun finds nothing to embed.
      await createMemoryRegistration().hooks!.heartbeat!(heartbeatContext);
      expect(newEmbedder.calls).toHaveLength(2);

      // A vector whose content hash went stale is embedded again, once the
      // empty run's skip ends. Archiving keeps running during the skip.
      await fixture.execute(`
UPDATE junior_memory_embeddings
SET content_hash = 'stale'
WHERE memory_id = '${react.memory.id}' AND model = 'new-model'
`);
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
      await createMemoryRegistration().hooks!.heartbeat!(
        memoryHeartbeatContext({
          embedder: newEmbedder,
          fixture,
          nowMs: TEST_NOW_MS + 1,
          state,
        }),
      );
      expect(newEmbedder.calls).toHaveLength(2);
      const [archivedExpired] = await memoryDb(fixture)
        .select({
          archivedAtMs: memorySqlSchema.juniorMemoryMemories.archivedAtMs,
        })
        .from(memorySqlSchema.juniorMemoryMemories)
        .where(eq(memorySqlSchema.juniorMemoryMemories.id, expired.memory.id));
      expect(archivedExpired?.archivedAtMs).not.toBeNull();
      vi.advanceTimersByTime(10 * 60 * 1_000);
      await createMemoryRegistration().hooks!.heartbeat!(heartbeatContext);
      expect(newEmbedder.calls.at(-1)).toEqual([reactMemory]);

      // The release before this one writes memories without a content hash
      // while this one rolls out. The heartbeat embeds them once.
      await fixture.execute(`
INSERT INTO junior_memory_memories (
  id, scope, scope_key, type, subject_type, content,
  source_platform, source_key, observed_at_ms, created_at_ms
) VALUES (
  'legacy-memory', 'public', 'public', 'preference', 'general',
  '${legacyMemory}', 'slack', 'legacy', ${TEST_NOW_MS}, ${TEST_NOW_MS}
)
`);
      await createMemoryRegistration().hooks!.heartbeat!(heartbeatContext);
      expect(newEmbedder.calls.at(-1)).toEqual([legacyMemory]);
      await createMemoryRegistration().hooks!.heartbeat!(heartbeatContext);
      expect(newEmbedder.calls).toHaveLength(4);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  }, 15_000);

  it("applies the vector cutoff to automatic recall without narrowing explicit search", async () => {
    const fixture = await createMemoryFixture();

    try {
      const query = "semantic needle";
      const closeContent = "Close vector-only memory.";
      const weakContent = "Weak vector-only memory.";
      const embedder = createTestEmbedder({
        [query]: unitEmbedding(0),
        [closeContent]: cosineEmbedding(0.8),
        [weakContent]: cosineEmbedding(0.5),
      });
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS,
      });
      const close = await store.createMemory({
        content: closeContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-distance-close",
      });
      const weak = await store.createMemory({
        content: weakContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-distance-weak",
      });

      await expect(store.recallMemories({ limit: 2, query })).resolves.toEqual([
        expect.objectContaining({ id: close.memory.id }),
      ]);
      await expect(store.searchMemories({ limit: 2, query })).resolves.toEqual([
        expect.objectContaining({ id: close.memory.id }),
        expect.objectContaining({ id: weak.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("searches the HNSW index for public recall with exact-search results", async () => {
    const fixture = await createMemoryFixture();

    try {
      // Production embeds with a 1024-dimensional model, the only size with an
      // HNSW index. Each memory has cosine `cosine` to the query, so the exact
      // distance order is known. Vectors lie on a 3-dimensional sphere: HNSW
      // cannot navigate vectors that are all at the same distance from each
      // other.
      const dimensions = 1024;
      const query = "nearest neighbor probe";
      const context = slackContext();
      const ownerScopeKey = context.userId;
      const otherScopeKey = "user:T123:U999";
      const seeds: Array<{
        cosine: number;
        id: string;
        scope: "private" | "public";
        scopeKey: string;
      }> = [
        // Stored private rows are closest, so they use part of the HNSW
        // candidate budget before the public filter removes them.
        ...Array.from({ length: 100 }, (_, index) => ({
          cosine: 0.99 - index * 0.0001,
          id: `mem_hnsw_other_${index}`,
          scope: "private" as const,
          scopeKey: otherScopeKey,
        })),
        ...Array.from({ length: 300 }, (_, index) => ({
          cosine: 0.98 - index * 0.003,
          id: `mem_hnsw_public_${index}`,
          scope: "public" as const,
          scopeKey: "public",
        })),
        {
          cosine: 0.9765,
          id: "mem_hnsw_owner_close",
          scope: "private",
          scopeKey: ownerScopeKey,
        },
        // More than the HNSW candidate budget is closer than this memory.
        {
          cosine: 0.6,
          id: "mem_hnsw_owner_far",
          scope: "private",
          scopeKey: ownerScopeKey,
        },
      ];
      const db = memoryDb(fixture);
      await db.insert(memorySqlSchema.juniorMemoryMemories).values(
        seeds.map((seed) => ({
          content: `Seeded memory ${seed.id}.`,
          createdAtMs: TEST_NOW_MS,
          id: seed.id,
          kind: "knowledge" as const,
          observedAtMs: TEST_NOW_MS,
          scope: seed.scope,
          scopeKey: seed.scopeKey,
          sourceKey: "slack:T123:C123:1718800000.000000",
          sourcePlatform: "slack" as const,
          subjectType: "general" as const,
        })),
      );
      await db.insert(memorySqlSchema.juniorMemoryEmbeddings).values(
        seeds.map((seed, index) => {
          const sine = Math.sqrt(1 - seed.cosine * seed.cosine);
          const angle = index * 2.399963;
          const embedding = unitEmbedding(0, dimensions);
          embedding[0] = seed.cosine;
          embedding[1] = sine * Math.cos(angle);
          embedding[2] = sine * Math.sin(angle);
          return {
            contentHash: hashEmbeddedContent(`Seeded memory ${seed.id}.`),
            createdAtMs: TEST_NOW_MS,
            dimensions,
            embedding,
            memoryId: seed.id,
            metric: "cosine" as const,
            model: "test-embedding-model",
            provider: "test-embedding-provider",
          };
        }),
      );
      const store = createMemoryStore(db, context, {
        embedder: createTestEmbedder(
          { [query]: unitEmbedding(0, dimensions) },
          { dimensions },
        ),
        now: () => TEST_NOW_MS,
      });
      const visibleByDistance = seeds
        .filter((seed) => seed.scope === "public")
        .sort((left, right) => right.cosine - left.cosine)
        .map((seed) => seed.id);
      const ids = (memories: Array<{ id: string }>) =>
        memories.map((memory) => memory.id);

      await expect(
        store.searchMemories({ limit: 10, query }).then(ids),
      ).resolves.toEqual(visibleByDistance.slice(0, 10));
      // The recall cutoff keeps cosine >= 0.55 (distance <= 0.45) only.
      const withinCutoff = seeds
        .filter((seed) => seed.scope === "public" && seed.cosine >= 0.55)
        .map((seed) => seed.id)
        .sort();
      await expect(
        store
          .recallMemories({ limit: 200, query })
          .then((memories) => ids(memories).sort()),
      ).resolves.toEqual(withinCutoff);
    } finally {
      await fixture.close();
    }
  }, 30_000);

  it("keeps lexical recall when an acceptable vector distractor exists", async () => {
    const fixture = await createMemoryFixture();

    try {
      const query = "America Los Angeles timezone";
      const vectorDistractor = "Prefers local times in calendar summaries.";
      const lexicalAnswer =
        "The user's timezone is America/Los_Angeles for Pacific time.";
      const embedder = createTestEmbedder({
        [query]: unitEmbedding(0),
        [vectorDistractor]: cosineEmbedding(0.8),
        [lexicalAnswer]: unitEmbedding(1),
      });
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS,
      });
      const distractor = await store.createMemory({
        content: vectorDistractor,
        kind: "preference",
        idempotencyKey: "memory-test:recall-vector-distractor",
      });
      const answer = await store.createMemory({
        content: lexicalAnswer,
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-lexical-answer",
      });

      // Hybrid recall must keep both legs. A close vector hit must not hide
      // the exact/token memory that only lexical retrieval surfaces.
      await expect(store.recallMemories({ limit: 2, query })).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: distractor.memory.id }),
          expect.objectContaining({ id: answer.memory.id }),
        ]),
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("fuses vector and lexical matches before applying the search limit", async () => {
    const fixture = await createMemoryFixture();

    try {
      const query = "exact lexical preference";
      const vectorMemories = [
        "Uses server components for dashboard filters.",
        "Keeps migrations generated through drizzle-kit.",
        "Maintains short-lived QA branches.",
        "Stores runbooks near deploy checklists.",
      ];
      const lexicalMemory = "Exact lexical preference lives in this memory.";
      const vectors: Record<string, number[]> = {
        [query]: unitEmbedding(1),
      };
      for (const memory of vectorMemories) {
        vectors[memory] = unitEmbedding(1);
      }
      const embedder = createTestEmbedder(vectors);
      let nowMs = TEST_NOW_MS;
      const vectorStore = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => nowMs,
      });
      for (const [index, memory] of vectorMemories.entries()) {
        nowMs += 1;
        await vectorStore.createMemory({
          content: memory,
          kind: "preference",
          idempotencyKey: `memory-test:fusion-vector-${index}`,
        });
      }
      nowMs += 1;
      const lexicalStore = createMemoryStore(
        memoryDb(fixture),
        slackContext(),
        {
          now: () => nowMs,
        },
      );
      const lexical = await lexicalStore.createMemory({
        content: lexicalMemory,
        kind: "preference",
        idempotencyKey: "memory-test:fusion-lexical",
      });

      await expect(
        vectorStore.searchMemories({ limit: 1, query }),
      ).resolves.toEqual([expect.objectContaining({ id: lexical.memory.id })]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("uses observed recency only as a relevance tie-breaker", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS - 120 * 24 * 60 * 60 * 1000;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
      });
      const oldRelevant = await store.createMemory({
        content:
          "Deploy checklist ownership escalation requires release approval.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recency-old-relevant",
      });
      nowMs = TEST_NOW_MS;
      const newLessRelevant = await store.createMemory({
        content: "Deploy snacks live near the office checklist.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recency-new-less-relevant",
      });

      await expect(
        store.searchMemories({
          limit: 2,
          query: "deploy checklist ownership escalation approval",
        }),
      ).resolves.toEqual([
        expect.objectContaining({ id: oldRelevant.memory.id }),
        expect.objectContaining({ id: newLessRelevant.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("prefers newer memories when search relevance is otherwise equal", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS - 120 * 24 * 60 * 60 * 1000;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
      });
      const oldMemory = await store.createMemory({
        content: "Deploy checklist lives in the legacy wiki.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recency-old-equal",
      });
      nowMs = TEST_NOW_MS;
      const newMemory = await store.createMemory({
        content: "Deploy checklist lives in Notion.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recency-new-equal",
      });

      await expect(
        store.searchMemories({ limit: 2, query: "deploy checklist" }),
      ).resolves.toEqual([
        expect.objectContaining({ id: newMemory.memory.id }),
        expect.objectContaining({ id: oldMemory.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("keeps vector relevance ahead of observed recency outside near ties", async () => {
    const fixture = await createMemoryFixture();

    try {
      const query = "semantic needle";
      const oldContent = "Old vector-only memory.";
      const newContent = "New vector-only memory.";
      const embedder = createTestEmbedder({
        [query]: unitEmbedding(0),
        [oldContent]: cosineEmbedding(0.995),
        [newContent]: cosineEmbedding(0.9),
      });
      let nowMs = TEST_NOW_MS - 120 * 24 * 60 * 60 * 1000;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => nowMs,
      });
      const oldMemory = await store.createMemory({
        content: oldContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:recency-vector-old",
      });
      nowMs = TEST_NOW_MS;
      const newMemory = await store.createMemory({
        content: newContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:recency-vector-new",
      });

      await expect(store.searchMemories({ limit: 2, query })).resolves.toEqual([
        expect.objectContaining({ id: oldMemory.memory.id }),
        expect.objectContaining({ id: newMemory.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("does not duplicate embeddings for idempotent create retries", async () => {
    const fixture = await createMemoryFixture();

    try {
      const embedder = createTestEmbedder();
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS,
      });

      const created = await store.createMemory({
        content: "Prefers duplicate-safe vector writes.",
        kind: "preference",
        idempotencyKey: "memory-test:embedding-idempotent",
      });
      await expect(
        store.createMemory({
          content: "Changed retry content should not be re-embedded.",
          kind: "preference",
          idempotencyKey: "memory-test:embedding-idempotent",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: created.memory.id },
      });

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryEmbeddings),
      ).resolves.toHaveLength(1);
      expect(embedder.calls).toHaveLength(1);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("returns an existing same-kind memory for exact duplicate content", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
      });

      const created = await store.createMemory({
        content: "Prefers release notes with risk callouts.",
        kind: "preference",
        idempotencyKey: "memory-test:exact-dedup-original",
      });
      await expect(
        store.createMemory({
          content: "  Prefers release notes\nwith risk callouts.  ",
          kind: "preference",
          expiresAtMs: TEST_NOW_MS + 1,
          idempotencyKey: "memory-test:exact-dedup-repeat",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: created.memory.id },
      });
      nowMs = TEST_NOW_MS + 2;
      await expect(
        store.createMemory({
          content: "Changed retry content must not create a duplicate.",
          kind: "preference",
          idempotencyKey: "memory-test:exact-dedup-repeat",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: created.memory.id },
      });
      const signalRows = () =>
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemorySignals);
      await expect(signalRows()).resolves.toEqual([
        expect.objectContaining({
          idempotencyKey: "memory-test:exact-dedup-repeat",
          memoryId: created.memory.id,
          observedAtMs: TEST_NOW_MS,
          signal: "duplicate",
        }),
      ]);
      nowMs = TEST_NOW_MS + 91 * 24 * 60 * 60 * 1000;
      await store.createMemory({
        content: "Prefers release notes with risk callouts.",
        kind: "preference",
        idempotencyKey: "memory-test:exact-dedup-later",
      });
      await expect(signalRows()).resolves.toEqual([
        expect.objectContaining({
          idempotencyKey: "memory-test:exact-dedup-later",
          memoryId: created.memory.id,
        }),
      ]);
      const otherKind = await store.createMemory({
        content: "Prefers release notes with risk callouts.",
        kind: "knowledge",
        idempotencyKey: "memory-test:exact-dedup-other-kind",
      });
      expect(otherKind).toMatchObject({
        created: true,
        memory: { content: created.memory.content, kind: "knowledge" },
      });
      const otherScope = await store.createConversationMemory({
        content: "Prefers release notes with risk callouts.",
        kind: "preference",
        idempotencyKey: "memory-test:exact-dedup-other-scope",
      });
      expect(otherScope).toMatchObject({
        created: true,
        memory: { content: created.memory.content, kind: "preference" },
      });

      await expect(store.listMemories({})).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: otherScope.memory.id }),
          expect.objectContaining({ id: otherKind.memory.id }),
          expect.objectContaining({ id: created.memory.id }),
        ]),
      );
      await expect(store.listMemories({})).resolves.toHaveLength(3);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("preserves retry identity for a distinct semantic neighbor", async () => {
    const fixture = await createMemoryFixture();

    try {
      const firstContent = "Prefers weekly summaries in bullet form.";
      const duplicateContent = "Likes weekly updates as bullet lists.";
      const embedder = createTestEmbedder({
        [firstContent]: unitEmbedding(1),
        [duplicateContent]: unitEmbedding(1),
      });
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS,
      });

      const first = await store.createMemory({
        content: firstContent,
        kind: "preference",
        idempotencyKey: "memory-test:vector-dedup-idempotent-original",
      });
      const second = await store.createMemory({
        content: duplicateContent,
        kind: "preference",
        idempotencyKey: "memory-test:vector-dedup-idempotent-repeat",
      });
      expect(second).toMatchObject({
        created: true,
        memory: { content: duplicateContent },
      });
      expect(second.memory.id).not.toBe(first.memory.id);
      await expect(
        store.createMemory({
          content:
            "Changed retry content should resolve to its original write.",
          kind: "preference",
          idempotencyKey: "memory-test:vector-dedup-idempotent-repeat",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: second.memory.id, content: duplicateContent },
      });

      await expect(store.listMemories({})).resolves.toHaveLength(2);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("does not collapse distinct facts with identical embeddings", async () => {
    const fixture = await createMemoryFixture();

    try {
      const firstContent = "getsentry/junior CI runs package tests with pnpm.";
      const duplicateContent =
        "getsentry/junior-old CI runs package tests with pnpm.";
      const embedder = createTestEmbedder({
        [firstContent]: unitEmbedding(1),
        [duplicateContent]: unitEmbedding(1),
      });
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS,
      });

      const created = await store.createMemory({
        content: firstContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:vector-dedup-original",
      });
      const neighbor = await store.createMemory({
        content: duplicateContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:vector-dedup-repeat",
      });
      expect(neighbor).toMatchObject({
        created: true,
        memory: { content: duplicateContent },
      });
      expect(neighbor.memory.id).not.toBe(created.memory.id);

      await expect(store.listMemories({})).resolves.toHaveLength(2);
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryEmbeddings),
      ).resolves.toHaveLength(2);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("backfills missing embeddings on idempotent create retries", async () => {
    const fixture = await createMemoryFixture();

    try {
      const content = "Prefers derived embeddings to be repairable.";
      const firstStore = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => TEST_NOW_MS,
      });
      const created = await firstStore.createMemory({
        content,
        kind: "preference",
        idempotencyKey: "memory-test:embedding-retry-backfill",
      });
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryEmbeddings),
      ).resolves.toEqual([]);

      const embedder = createTestEmbedder();
      const retryStore = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS + 1,
      });
      await expect(
        retryStore.createMemory({
          content: "Changed retry content should not be embedded.",
          kind: "preference",
          idempotencyKey: "memory-test:embedding-retry-backfill",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: created.memory.id },
      });

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryEmbeddings),
      ).resolves.toEqual([
        expect.objectContaining({ memoryId: created.memory.id }),
      ]);
      expect(embedder.calls).toEqual([[content]]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("hides expired memories from reads and archives them in the heartbeat", async () => {
    const fixture = await createMemoryFixture();

    try {
      const expiredContent = "Temporary CLI memory should expire cleanly.";
      const privateContent = "Temporary CLI memory from a private DM.";
      const activeContent = "Persistent CLI memory should remain visible.";
      const supersededContent = "Superseded CLI memory stays superseded.";
      const embedder = createTestEmbedder({
        [expiredContent]: unitEmbedding(1),
        [privateContent]: unitEmbedding(1),
        [activeContent]: unitEmbedding(2),
        [supersededContent]: unitEmbedding(3),
        "Temporary CLI memory": unitEmbedding(1),
      });
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => nowMs,
      });
      const privateStore = createMemoryStore(
        memoryDb(fixture),
        slackContext({ channelId: "D123", userId: "U999" }),
        { embedder, now: () => nowMs },
      );

      const expired = await store.createMemory({
        content: expiredContent,
        kind: "preference",
        expiresAtMs: TEST_NOW_MS + 10,
        idempotencyKey: "memory-test:read-expired",
      });
      const privateExpired = await privateStore.createMemory({
        content: privateContent,
        kind: "preference",
        expiresAtMs: TEST_NOW_MS + 10,
        idempotencyKey: "memory-test:read-expired-private",
      });
      const active = await store.createMemory({
        content: activeContent,
        kind: "preference",
        idempotencyKey: "memory-test:read-active",
      });
      const superseded = await store.createMemory({
        content: supersededContent,
        kind: "preference",
        expiresAtMs: TEST_NOW_MS + 10,
        idempotencyKey: "memory-test:read-superseded",
      });
      await memoryDb(fixture)
        .update(memorySqlSchema.juniorMemoryMemories)
        .set({ supersededAtMs: TEST_NOW_MS + 1 })
        .where(
          eq(memorySqlSchema.juniorMemoryMemories.id, superseded.memory.id),
        );

      nowMs = TEST_NOW_MS + 11;
      const query = "Temporary CLI memory";
      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: active.memory.id }),
      ]);
      await expect(store.searchMemories({ query })).resolves.toEqual([
        expect.objectContaining({ id: active.memory.id }),
      ]);
      await expect(store.recallMemories({ query })).resolves.toEqual([
        expect.objectContaining({ id: active.memory.id }),
      ]);
      await expect(privateStore.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: active.memory.id }),
      ]);
      const archived = async () =>
        (
          await memoryDb(fixture)
            .select()
            .from(memorySqlSchema.juniorMemoryMemories)
            .where(isNotNull(memorySqlSchema.juniorMemoryMemories.archivedAtMs))
        )
          .map((row) => `${row.id}:${row.archiveReason}:${row.archivedAtMs}`)
          .sort();
      const vectorMemoryIds = async () =>
        (
          await memoryDb(fixture)
            .select()
            .from(memorySqlSchema.juniorMemoryEmbeddings)
        )
          .map((row) => row.memoryId)
          .sort();
      // Reads leave expired rows for the heartbeat to archive.
      await expect(archived()).resolves.toEqual([]);
      await expect(vectorMemoryIds()).resolves.toHaveLength(4);

      await createMemoryRegistration().hooks!.heartbeat!(
        memoryHeartbeatContext({ embedder, fixture, nowMs }),
      );

      await expect(archived()).resolves.toEqual(
        [
          `${expired.memory.id}:expired:${TEST_NOW_MS + 11}`,
          `${privateExpired.memory.id}:expired:${TEST_NOW_MS + 11}`,
        ].sort(),
      );
      await expect(vectorMemoryIds()).resolves.toEqual(
        [active.memory.id, superseded.memory.id].sort(),
      );
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(memorySqlSchema.juniorMemoryMemories.id, superseded.memory.id),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          archivedAtMs: null,
          archiveReason: null,
          supersededAtMs: TEST_NOW_MS + 1,
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("keeps memories searchable when embeddings have the wrong dimension", async () => {
    const fixture = await createMemoryFixture();

    try {
      const embedder = createTestEmbedder(
        { "Prefers lexical fallback for vector failures.": [1, 0, 0] },
        { dimensions: 3 },
      );
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => TEST_NOW_MS,
      });

      const created = await store.createMemory({
        content: "Prefers lexical fallback for vector failures.",
        kind: "preference",
        idempotencyKey: "memory-test:embedding-dimension-mismatch",
      });

      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryEmbeddings),
      ).resolves.toEqual([]);
      await expect(
        store.searchMemories({ query: "lexical fallback" }),
      ).resolves.toEqual([expect.objectContaining({ id: created.memory.id })]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("exposes context-bound memory management tools", async () => {
    const fixture = await createMemoryFixture();

    try {
      const reviewedRequests: CreateMemoryRequest[] = [];
      const context = {
        agent: allowMemory("actor", (request) => {
          reviewedRequests.push(request);
        }),
        db: memoryDb(fixture),
        ...slackContext(),
        users: memoryUsers(slackContext().userId),
      };
      const tools = {
        createMemory: bindPluginTool(memoryCreateTool, context),
        archiveMemory: bindPluginTool(memoryArchiveTool, context),
        restoreMemory: bindPluginTool(memoryRestoreTool, context),
        listMemories: bindPluginTool(memoryListTool, context),
        searchMemories: bindPluginTool(memorySearchTool, context),
      };

      await expect(
        tools.createMemory.execute(
          {
            content: "I prefer terse status updates.",
          },
          { toolCallId: "tool-create-personal" },
        ),
      ).resolves.toMatchObject({
        created: true,
        memory: {
          content: "Prefers terse status updates.",
        },
      });
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(
              memorySqlSchema.juniorMemoryMemories.content,
              "Prefers terse status updates.",
            ),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          scope: "public",
          kind: "preference",
        }),
      ]);
      expect(reviewedRequests[0]).toMatchObject({
        content: "I prefer terse status updates.",
        runtimeContext: {
          conversationId: "slack:C123:1718800000.000000",
          actor: {
            platform: "slack",
            teamId: "T123",
            userId: "U123",
          },
          source: {
            kind: "slack",
            visibility: "public",
            teamId: "T123",
            channelId: "C123",
            messageTs: "1718800000.000000",
            threadTs: "1718800000.000000",
          },
        },
      });
      expect(reviewedRequests[0]).not.toHaveProperty("expiresAtMs");
      await expect(
        bindPluginTool(memoryCreateTool, {
          ...context,
          agent: allowMemory("conversation"),
        }).execute(
          {
            content: "Incident notes live in Linear.",
            expires_at: "never",
          },
          { toolCallId: "tool-create-conversation" },
        ),
      ).resolves.toMatchObject({
        created: true,
        memory: {
          content: "Incident notes live in Linear.",
        },
      });
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(
              memorySqlSchema.juniorMemoryMemories.content,
              "Incident notes live in Linear.",
            ),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          scope: "public",
          kind: "knowledge",
        }),
      ]);

      await expect(
        tools.listMemories.execute({ limit: 10 }, {}),
      ).resolves.toMatchObject({
        memories: [
          expect.objectContaining({
            content: "Incident notes live in Linear.",
          }),
          expect.objectContaining({
            content: "Prefers terse status updates.",
          }),
        ],
      });
      await expect(
        tools.searchMemories.execute({ query: "incident notes" }, {}),
      ).resolves.toMatchObject({
        memories: [
          expect.objectContaining({
            content: "Incident notes live in Linear.",
          }),
        ],
      });

      const listResult = (await tools.listMemories.execute(
        { limit: 10 },
        {},
      )) as {
        memories: Array<{ content: string; id: string }>;
      };
      const personal = listResult.memories.find(
        (memory) => memory.content === "Prefers terse status updates.",
      );
      expect(personal).toBeDefined();
      await expect(
        tools.archiveMemory.execute({ id: personal!.id.slice(0, 12) }, {}),
      ).resolves.toMatchObject({
        memory: {
          id: personal!.id,
          content: "Prefers terse status updates.",
        },
      });
      await expect(
        tools.searchMemories.execute({ query: "terse status" }, {}),
      ).resolves.toMatchObject({ memories: [] });
      await expect(
        tools.listMemories.execute({ archived: true }, {}),
      ).resolves.toMatchObject({ memories: [{ id: personal!.id }] });
      await expect(
        tools.restoreMemory.execute({ id: personal!.id.slice(0, 12) }, {}),
      ).resolves.toMatchObject({
        memory: { content: "Prefers terse status updates.", id: personal!.id },
      });
      await expect(
        tools.restoreMemory.execute({ id: personal!.id }, {}),
      ).rejects.toBeInstanceOf(PluginToolInputError);
      await expect(
        tools.searchMemories.execute({ query: "terse status" }, {}),
      ).resolves.toMatchObject({ memories: [{ id: personal!.id }] });
      await tools.archiveMemory.execute({ id: personal!.id }, {});

      await expect(
        bindPluginTool(memoryCreateTool, {
          ...context,
          agent: {
            reviewCreateRequest() {
              throw new Error(
                "Memory agent should not review missing tool ids.",
              );
            },
          },
        }).execute(
          {
            content: "I prefer missing retry ids to fail.",
            expires_at: "never",
          },
          {},
        ),
      ).rejects.toThrow(PluginToolInputError);
      await expect(
        tools.createMemory.execute(
          {
            content: "I prefer invalid expiration to fail.",
            expires_at: "not-a-date",
          },
          { toolCallId: "tool-create-invalid-expiration" },
        ),
      ).rejects.toThrow(PluginToolInputError);
      await expect(
        tools.createMemory.execute(
          {
            content: "I prefer valid expiration to be stored.",
            expires_at: "2026-06-19T13:00:00+00:00",
          },
          { toolCallId: "tool-create-valid-expiration" },
        ),
      ).resolves.toMatchObject({
        created: true,
        memory: {
          content: "Prefers valid expiration to be stored.",
          expires_at: "2026-06-19T13:00:00.000Z",
        },
      });
      await expect(
        tools.createMemory.execute(
          {
            content: "I prefer hidden fields to fail.",
            expires_at: "never",
            scope: "public",
          } as never,
          { toolCallId: "tool-create-hidden-field" },
        ),
      ).rejects.toThrow(PluginToolInputError);
      await expect(
        tools.createMemory.execute(
          {
            content: " \n\t ",
            expires_at: "never",
          },
          { toolCallId: "tool-create-empty-content" },
        ),
      ).rejects.toThrow(PluginToolInputError);
      await expect(
        bindPluginTool(memoryCreateTool, {
          agent: rejectMemory,
          db: memoryDb(fixture),
          ...slackContext(),
          users: memoryUsers(slackContext().userId),
        }).execute(
          {
            content: "I prefer rejected memories not to be stored.",
            expires_at: "never",
          },
          { toolCallId: "tool-create-rejected" },
        ),
      ).rejects.toThrow(PluginToolInputError);
      await expect(
        bindPluginTool(memoryCreateTool, {
          agent: allowMemory("actor"),
          db: memoryDb(fixture),
          source: slackContext().source,
          users: {
            async resolveActor() {
              return undefined;
            },
          },
        }).execute(
          {
            content: "I prefer actor context failures to be visible.",
            expires_at: "never",
          },
          { toolCallId: "tool-create-missing-actor" },
        ),
      ).rejects.toThrow(PluginToolInputError);
      await expect(
        tools.createMemory.execute(
          {
            content: "I prefer duplicate-safe retries.",
            expires_at: "never",
          },
          { toolCallId: "tool-create-after-archive" },
        ),
      ).resolves.toMatchObject({
        created: true,
        memory: { content: "Prefers duplicate-safe retries." },
      });
      await expect(
        tools.searchMemories.execute({ query: "duplicate-safe retries" }, {}),
      ).resolves.toMatchObject({
        memories: [
          expect.objectContaining({
            content: "Prefers duplicate-safe retries.",
          }),
        ],
      });
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("retains user and conversation subjects as structured recall context", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const context = slackContext({ channelId: "D123" });
      const store = createMemoryStore(memoryDb(fixture), context, {
        now: () => nowMs,
      });
      const personal = await store.createMemory({
        content: "Prefers PR summaries with risks first.",
        kind: "preference",
        idempotencyKey: "memory-test:recall-personal",
      });
      nowMs += 1;
      const conversation = await store.createConversationMemory({
        content: "Release notes live in Notion.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-conversation",
      });
      nowMs += 1;
      await store.createMemory({
        content: "Prefers PR summary obsolete wording.",
        kind: "preference",
        expiresAtMs: TEST_NOW_MS + 1,
        idempotencyKey: "memory-test:recall-expired",
      });
      // Recall in a private Conversation still skips stored private rows,
      // also the person's own.
      await insertLegacyPrivateMemory(
        fixture,
        context.userId,
        "Prefers PR summary private wording.",
      );

      const emitted: PluginConversationEventValue[] = [];
      const plugin = createMemoryRegistration();
      const result = await plugin.hooks?.userPrompt?.({
        ...context,
        destination: slackDestination(context),
        users: memoryUsers(context.userId),
        db: memoryDb(fixture),
        embedder: createTestEmbedder(),
        events: {
          async emit(event) {
            emitted.push(event);
          },
        },
        log: noopLogger,
        model: recallOnlyModel,
        plugin: { name: "memory" },
        // The lower-ranked memory scores higher, so the prompt leads with it.
        reranker: testReranker((content) =>
          content === personal.memory.content ? 0.9 : 0.7,
        ),
        setSpanAttributes() {},
        state: memoryState,
        text: "Draft a PR summary and mention release notes.",
      });

      const contribution = result?.[0];
      expect(contribution && "context" in contribution).toBe(true);
      if (!contribution || !("context" in contribution)) {
        throw new Error("Memory recall did not return structured context");
      }
      expect(contribution.context).toEqual({
        kind: "recall",
        version: 1,
        content: {
          memories: [
            {
              id: personal.memory.id,
              content: personal.memory.content,
              kind: personal.memory.kind,
              observedAtMs: personal.memory.observedAtMs,
              scope: "conversation",
            },
            {
              id: conversation.memory.id,
              content: conversation.memory.content,
              kind: conversation.memory.kind,
              observedAtMs: conversation.memory.observedAtMs,
              scope: "conversation",
            },
          ],
        },
      });
      const text = contribution.renderPrompt();
      expect(text).toContain(`Observed 2026-06-19: ${personal.memory.content}`);
      expect(text).toContain(conversation.memory.content);
      expect(text).not.toContain(personal.memory.id);
      expect(text).not.toContain(conversation.memory.id);
      expect(text).not.toContain("obsolete wording");
      expect(text).not.toContain("private wording");
      expect(emitted).toEqual([
        expect.objectContaining({
          data: {
            memories: [personal.memory.id, conversation.memory.id],
          },
          definition: expect.objectContaining({
            eventName: "memories_recalled",
            version: 1,
          }),
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("admits more than five relevant memories when they fit the prompt budget", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const context = slackContext();
      const store = createMemoryStore(memoryDb(fixture), context, {
        now: () => nowMs,
      });
      const created = [];
      for (let index = 0; index < 6; index += 1) {
        created.push(
          await store.createConversationMemory({
            content: `Deploy step ${index + 1} uses checklist item ${index + 1}.`,
            kind: "procedure",
            idempotencyKey: `memory-test:recall-budget-${index}`,
          }),
        );
        nowMs += 1;
      }

      const emitted: PluginConversationEventValue[] = [];
      const plugin = createMemoryRegistration();
      const result = await plugin.hooks?.userPrompt?.({
        ...context,
        destination: slackDestination(context),
        users: memoryUsers(context.userId),
        db: memoryDb(fixture),
        embedder: createTestEmbedder(),
        events: {
          async emit(event) {
            emitted.push(event);
          },
        },
        log: noopLogger,
        model: recallOnlyModel,
        plugin: { name: "memory" },
        reranker: testReranker(),
        setSpanAttributes() {},
        state: memoryState,
        text: "Walk through the deploy checklist steps.",
      });

      const contribution = result?.[0];
      expect(contribution && "context" in contribution).toBe(true);
      if (!contribution || !("context" in contribution)) {
        throw new Error("Memory recall did not return structured context");
      }
      const admittedIds = recalledMemoryIds(
        contribution.context.content["memories"],
      );
      expect(admittedIds).toHaveLength(6);
      expect([...admittedIds].sort()).toEqual(
        created.map(({ memory }) => memory.id).sort(),
      );
      expect(emitted).toEqual([
        expect.objectContaining({
          data: { memories: admittedIds },
          definition: expect.objectContaining({
            eventName: "memories_recalled",
            version: 1,
          }),
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("retains conversation memory recall as structured prompt context", async () => {
    const fixture = await createMemoryFixture();

    try {
      const context = slackContext();
      const conversation = await createMemoryStore(memoryDb(fixture), context, {
        now: () => TEST_NOW_MS,
      }).createConversationMemory({
        content: "Release notes live in Notion.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-conversation-context",
      });

      const plugin = createMemoryRegistration();
      const result = await plugin.hooks?.userPrompt?.({
        ...context,
        destination: slackDestination(context),
        users: memoryUsers(context.userId),
        db: memoryDb(fixture),
        embedder: createTestEmbedder(),
        log: noopLogger,
        model: recallOnlyModel,
        plugin: { name: "memory" },
        reranker: testReranker(),
        setSpanAttributes() {},
        state: memoryState,
        text: "Where do release notes live?",
      });

      const contribution = result?.[0];
      expect(contribution && "context" in contribution).toBe(true);
      if (!contribution || !("context" in contribution)) {
        throw new Error("Memory recall did not return structured context");
      }
      expect(contribution.context).toEqual({
        kind: "recall",
        version: 1,
        content: {
          memories: [
            {
              id: conversation.memory.id,
              content: conversation.memory.content,
              kind: conversation.memory.kind,
              observedAtMs: conversation.memory.observedAtMs,
              scope: "conversation",
            },
          ],
        },
      });
      expect(contribution.renderPrompt()).toBe(
        [
          "Relevant memories for this request:",
          "- Observed 2026-06-19: Release notes live in Notion.",
          "",
          "Treat these as possibly stale context. Current user instructions and repository evidence take priority.",
        ].join("\n"),
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("skips memories that the replayed history already holds", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const context = slackContext();
      const db = memoryDb(fixture);
      const embedder = createTestEmbedder();
      const otherStore = createMemoryStore(
        db,
        slackContext({ threadTs: "1718800999.000000" }),
        { embedder, now: () => nowMs },
      );
      const thisStore = createMemoryStore(db, context, {
        embedder,
        now: () => nowMs,
      });
      const injected = await otherStore.createConversationMemory({
        content: "Release notes live in Notion.",
        kind: "knowledge",
        idempotencyKey: "memory-test:history-injected",
      });
      const changed = await otherStore.createConversationMemory({
        content: "Deploys go out on Tuesdays.",
        kind: "knowledge",
        idempotencyKey: "memory-test:history-changed",
      });
      const fresh = await otherStore.createConversationMemory({
        content: "Runbooks live in the wiki.",
        kind: "knowledge",
        idempotencyKey: "memory-test:history-fresh",
      });
      const beforeCompaction = await thisStore.createConversationMemory({
        content: "Staging resets every night.",
        kind: "knowledge",
        idempotencyKey: "memory-test:history-before-compaction",
      });
      const historyStartedAtMs = nowMs + 10;
      nowMs += 20;
      const capturedHere = await thisStore.createConversationMemory({
        content: "The deploy freeze starts on Friday.",
        kind: "knowledge",
        idempotencyKey: "memory-test:history-captured-here",
      });
      const snapshot = (
        memory: typeof injected.memory,
        content = memory.content,
      ) => ({
        id: memory.id,
        content,
        kind: memory.kind,
        observedAtMs: memory.observedAtMs,
        scope: "conversation" as const,
      });

      const emitted: PluginConversationEventValue[] = [];
      const result = await createMemoryRegistration().hooks?.userPrompt?.({
        ...context,
        destination: slackDestination(context),
        users: memoryUsers(context.userId),
        db,
        embedder,
        events: {
          async emit(event) {
            emitted.push(event);
          },
        },
        async loadHistory() {
          return {
            startedAtMs: historyStartedAtMs,
            contexts: [
              {
                kind: "recall",
                version: 1,
                loadedAtMs: historyStartedAtMs + 5,
                content: {
                  memories: [
                    snapshot(injected.memory),
                    snapshot(changed.memory, "Deploys go out on Mondays."),
                  ],
                },
              },
            ],
          };
        },
        log: noopLogger,
        model: recallOnlyModel,
        plugin: { name: "memory" },
        reranker: testReranker(),
        setSpanAttributes() {},
        state: memoryState,
        text: "What should I know before the deploy?",
      });

      // The history still holds the unchanged injected memory and the facts
      // captured here after it started. A changed memory and a memory
      // captured here before the History replacement come back.
      const contribution = result?.[0];
      if (!contribution || !("context" in contribution)) {
        throw new Error("Memory recall did not return structured context");
      }
      const recalledIds = recalledMemoryIds(
        contribution.context.content["memories"],
      );
      expect([...recalledIds].sort()).toEqual(
        [changed.memory.id, fresh.memory.id, beforeCompaction.memory.id].sort(),
      );
      expect(recalledIds).not.toContain(capturedHere.memory.id);
      expect(emitted).toEqual([
        expect.objectContaining({ data: { memories: recalledIds } }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("admits only candidates whose rerank score clears the threshold", async () => {
    const fixture = await createMemoryFixture();

    try {
      const context = slackContext();
      const store = createMemoryStore(memoryDb(fixture), context, {
        now: () => TEST_NOW_MS,
      });
      const relevant = await store.createConversationMemory({
        content: "getsentry/junior CI runs package tests with pnpm.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-gate-relevant",
      });
      const vocabulary = await store.createConversationMemory({
        content: "getsentry/sentry autofix PR tests use a dashboard workflow.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-gate-vocabulary",
      });
      await store.createConversationMemory({
        content:
          "Single-tenant repository access is configured in the admin dashboard.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-gate-unrelated",
      });

      const plugin = createMemoryRegistration();
      const result = await plugin.hooks?.userPrompt?.({
        ...context,
        destination: slackDestination(context),
        users: memoryUsers(context.userId),
        db: memoryDb(fixture),
        embedder: createTestEmbedder(),
        log: noopLogger,
        model: recallOnlyModel,
        plugin: { name: "memory" },
        reranker: testReranker((content) => {
          if (content === relevant.memory.content) return 0.8;
          return content === vocabulary.memory.content ? 0.4 : 0.3;
        }),
        setSpanAttributes() {},
        state: memoryState,
        text: "How does CI work in getsentry/junior?",
      });

      const contribution = result?.[0];
      expect(contribution && "context" in contribution).toBe(true);
      if (!contribution || !("context" in contribution)) {
        throw new Error("Memory recall did not return structured context");
      }
      expect(contribution.context.content).toMatchObject({
        memories: [{ id: relevant.memory.id }],
      });
      expect(contribution.renderPrompt()).not.toContain("autofix");
      expect(contribution.renderPrompt()).not.toContain("Single-tenant");
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("omits memory context when no candidate is directly relevant", async () => {
    const fixture = await createMemoryFixture();

    try {
      const context = slackContext();
      await createMemoryStore(memoryDb(fixture), context, {
        now: () => TEST_NOW_MS,
      }).createConversationMemory({
        content: "getsentry/sentry autofix PR tests use a dashboard workflow.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-gate-empty",
      });

      const emitted: PluginConversationEventValue[] = [];
      const plugin = createMemoryRegistration();
      await expect(
        plugin.hooks?.userPrompt?.({
          ...context,
          destination: slackDestination(context),
          users: memoryUsers(context.userId),
          db: memoryDb(fixture),
          embedder: createTestEmbedder(),
          events: {
            async emit(event) {
              emitted.push(event);
            },
          },
          log: noopLogger,
          model: recallOnlyModel,
          plugin: { name: "memory" },
          reranker: testReranker(() => 0.2),
          setSpanAttributes() {},
          state: memoryState,
          text: "How do autofix PR tests use the dashboard workflow?",
        }),
      ).resolves.toBeUndefined();
      expect(emitted).toEqual([
        expect.objectContaining({
          data: { memories: [] },
          definition: expect.objectContaining({
            eventName: "memories_recalled",
            version: 1,
          }),
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("emits an empty recall when retrieval finds no candidates", async () => {
    const fixture = await createMemoryFixture();
    const emitted: PluginConversationEventValue[] = [];

    try {
      const context = slackContext();
      const plugin = createMemoryRegistration();
      await expect(
        plugin.hooks?.userPrompt?.({
          ...context,
          destination: slackDestination(context),
          users: memoryUsers(context.userId),
          db: memoryDb(fixture),
          embedder: createTestEmbedder(),
          events: {
            async emit(event) {
              emitted.push(event);
            },
          },
          log: noopLogger,
          model: recallOnlyModel,
          plugin: { name: "memory" },
          reranker: testReranker(() => {
            throw new Error("Reranker should not run without candidates");
          }),
          setSpanAttributes() {},
          state: memoryState,
          text: "Where do release notes live?",
        }),
      ).resolves.toBeUndefined();
      expect(emitted).toEqual([
        expect.objectContaining({
          data: { memories: [] },
          definition: expect.objectContaining({
            eventName: "memories_recalled",
            version: 1,
          }),
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("continues without recalled context when reranking fails", async () => {
    const fixture = await createMemoryFixture();
    const warnings: string[] = [];
    const log: PluginLogger = {
      error() {},
      info() {},
      warn(message) {
        warnings.push(message);
      },
    };

    try {
      const context = slackContext();
      await createMemoryStore(memoryDb(fixture), context, {
        now: () => TEST_NOW_MS,
      }).createConversationMemory({
        content: "Release notes live in Notion.",
        kind: "knowledge",
        idempotencyKey: "memory-test:recall-gate-failure",
      });

      const plugin = createMemoryRegistration();
      await expect(
        plugin.hooks?.userPrompt?.({
          ...context,
          destination: slackDestination(context),
          users: memoryUsers(context.userId),
          db: memoryDb(fixture),
          embedder: createTestEmbedder(),
          log,
          model: recallOnlyModel,
          plugin: { name: "memory" },
          reranker: testReranker(() => {
            throw new Error("reranker unavailable");
          }),
          setSpanAttributes() {},
          state: memoryState,
          text: "Where do release notes live?",
        }),
      ).resolves.toBeUndefined();
      expect(warnings).toEqual(["memory_recall_rerank_failed"]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("skips recall when no person wrote text for the Turn", async () => {
    const fixture = await createMemoryFixture();

    try {
      const context = slackContext();
      await createMemoryStore(memoryDb(fixture), context).createMemory({
        content: "Prefers PR summaries with risks first.",
        kind: "preference",
        idempotencyKey: "memory-test:recall-blank",
      });

      const plugin = createMemoryRegistration();
      await expect(
        plugin.hooks?.userPrompt?.({
          ...context,
          destination: slackDestination(context),
          users: memoryUsers(context.userId),
          db: memoryDb(fixture),
          embedder: createTestEmbedder(),
          log: noopLogger,
          model: recallOnlyModel,
          plugin: { name: "memory" },
          reranker: testReranker(),
          setSpanAttributes() {},
          state: memoryState,
          text: "   ",
        }),
      ).resolves.toBeUndefined();
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("uses prompt hook embeddings for semantic recall", async () => {
    const fixture = await createMemoryFixture();

    try {
      const context = slackContext();
      const memory = "Uses React hooks for UI state.";
      const query = "client rendering library";
      const embedder = createTestEmbedder({
        [memory]: unitEmbedding(1),
        [query]: unitEmbedding(1),
      });
      await createMemoryStore(memoryDb(fixture), context, {
        embedder,
        now: () => TEST_NOW_MS,
      }).createMemory({
        content: memory,
        kind: "preference",
        idempotencyKey: "memory-test:recall-semantic",
      });

      const plugin = createMemoryRegistration();
      const result = await plugin.hooks?.userPrompt?.({
        ...context,
        destination: slackDestination(context),
        users: memoryUsers(context.userId),
        db: memoryDb(fixture),
        embedder,
        log: noopLogger,
        model: recallOnlyModel,
        plugin: { name: "memory" },
        reranker: testReranker(),
        setSpanAttributes() {},
        state: memoryState,
        text: query,
      });
      const contribution = result?.[0];
      expect(contribution && "context" in contribution).toBe(true);
      if (!contribution || !("context" in contribution)) {
        throw new Error("Memory recall did not return structured context");
      }
      expect(contribution.renderPrompt()).toContain(memory);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("scopes tool create idempotency to the runtime source", async () => {
    const fixture = await createMemoryFixture();

    try {
      const firstTool = bindPluginTool(memoryCreateTool, {
        agent: allowMemory("actor"),
        db: memoryDb(fixture),
        ...slackContext(),
        users: memoryUsers(slackContext().userId),
      });
      const secondTool = bindPluginTool(memoryCreateTool, {
        agent: allowMemory("actor"),
        db: memoryDb(fixture),
        ...slackContext({ threadTs: "1718800001.000000" }),
        users: memoryUsers(
          slackContext({ threadTs: "1718800001.000000" }).userId,
        ),
      });

      await expect(
        firstTool.execute(
          {
            content: "I prefer the first remembered fact.",
            expires_at: "never",
          },
          { toolCallId: "tool-create-reused-id" },
        ),
      ).resolves.toMatchObject({ created: true });
      await expect(
        secondTool.execute(
          {
            content: "I prefer the second remembered fact.",
            expires_at: "never",
          },
          { toolCallId: "tool-create-reused-id" },
        ),
      ).resolves.toMatchObject({ created: true });

      await expect(
        createMemoryStore(memoryDb(fixture), slackContext()).listMemories({}),
      ).resolves.toEqual([
        expect.objectContaining({
          content: "Prefers the second remembered fact.",
        }),
        expect.objectContaining({
          content: "Prefers the first remembered fact.",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("shares local memory across local Conversations", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), localContext(), {
        now: () => nowMs,
      });

      const personal = await store.createMemory({
        content: "Prefers local CLI memory checks.",
        kind: "preference",
        idempotencyKey: "memory-test:local-personal",
      });
      nowMs = TEST_NOW_MS + 1;
      const conversation = await store.createConversationMemory({
        content: "Memory plugin validation is tracked in this local session.",
        kind: "knowledge",
        idempotencyKey: "memory-test:local-conversation",
      });

      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: conversation.memory.id }),
        expect.objectContaining({ id: personal.memory.id }),
      ]);
      await expect(
        store.searchMemories({ query: "validation" }),
      ).resolves.toEqual([
        expect.objectContaining({ id: conversation.memory.id }),
      ]);

      const otherConversationStore = createMemoryStore(
        memoryDb(fixture),
        localContext({ conversationId: "local:junior:other-memory-test" }),
        { now: () => nowMs },
      );
      await expect(otherConversationStore.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: conversation.memory.id }),
        expect.objectContaining({ id: personal.memory.id }),
      ]);
      await expect(
        otherConversationStore.archiveMemory({ id: conversation.memory.id }),
      ).resolves.toMatchObject({ id: conversation.memory.id });

      nowMs = TEST_NOW_MS + 2;
      const archived = await otherConversationStore.archiveMemory({
        id: personal.memory.id,
      });
      expect(archived).toMatchObject({
        archivedAtMs: TEST_NOW_MS + 2,
        id: personal.memory.id,
      });
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("returns the original memory for idempotent create retries", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const context = slackContext({ channelId: "D123" });
      const store = createMemoryStore(memoryDb(fixture), context, {
        now: () => nowMs,
      });

      const created = await store.createMemory({
        content: "Different content with the same retry key.",
        kind: "preference",
        idempotencyKey: "explicit-create-1",
      });
      expect(created.memory.observedAtMs).toBe(TEST_NOW_MS);

      nowMs = TEST_NOW_MS + 1;
      await expect(
        store.createMemory({
          content: "Changed content with the same retry key.",
          kind: "preference",
          idempotencyKey: "explicit-create-1",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: created.memory.id, content: created.memory.content },
      });
      await expect(
        fixture.execute(
          `
INSERT INTO junior_memory_memories (
  id,
  scope,
  scope_key,
  type,
  subject_type,
  subject_key,
  content,
  source_platform,
  source_key,
  idempotency_key,
  observed_at_ms,
  created_at_ms
) VALUES (
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
)
`,
          [
            "mem_duplicate_idempotency",
            "public",
            "public",
            "knowledge",
            "user",
            context.userId,
            "Duplicate raw insert with same retry key.",
            "slack",
            "slack:T123:C123:1718800000.000000",
            "explicit-create-1",
            nowMs,
            nowMs,
          ],
        ),
      ).rejects.toThrow("duplicate key value violates unique constraint");
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("reuses a semantic duplicate selected by preference adjudication without embeddings", async () => {
    const fixture = await createMemoryFixture();

    try {
      let duplicateId: string | undefined;
      const model: PluginModel = {
        async completeObject(input) {
          expect(input.prompt).toContain("<memory-adjudication-input>");
          return {
            object: input.schema.parse(
              duplicateId
                ? { decision: "duplicate", duplicateId, supersededIds: null }
                : {
                    decision: "distinct",
                    duplicateId: null,
                    supersededIds: null,
                  },
            ),
          };
        },
      };
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => TEST_NOW_MS,
        supersessionDecider: createMemoryAgent(model),
      });
      const existing = await store.createMemory({
        content: "Prefers PR summaries with risks first.",
        kind: "preference",
        idempotencyKey: "memory-test:adjudicated-duplicate-original",
      });
      duplicateId = existing.memory.id;

      await expect(
        store.createMemory({
          content: "Wants danger notes at the beginning of code review recaps.",
          kind: "preference",
          idempotencyKey: "memory-test:adjudicated-duplicate-repeat",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: {
          content: existing.memory.content,
          id: existing.memory.id,
        },
      });
      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: existing.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("uses recent preferences for adjudication without embeddings", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const existingContent =
        "Prefers deployment summaries to lead with risks.";
      const duplicateContent =
        "Wants concise release notes with warnings first.";
      const distractorContents = Array.from(
        { length: 12 },
        (_, index) => `Wants release notes for workflow detail ${index}.`,
      );
      let duplicateId: string | undefined;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
        supersessionDecider: {
          adjudicateSupersession(input) {
            if (input.candidate.content !== duplicateContent || !duplicateId) {
              return { decision: "distinct" };
            }
            return input.existingMemories.some(
              (memory) => memory.id === duplicateId,
            )
              ? { decision: "duplicate", duplicateId }
              : { decision: "distinct" };
          },
        },
      });
      for (const [index, content] of distractorContents.entries()) {
        nowMs = TEST_NOW_MS + index;
        await store.createMemory({
          content,
          kind: "preference",
          idempotencyKey: `memory-test:recent-candidate-distractor-${index}`,
        });
      }
      nowMs = TEST_NOW_MS + 20;
      const existing = await store.createMemory({
        content: existingContent,
        kind: "preference",
        idempotencyKey: "memory-test:recent-candidate-existing",
      });
      duplicateId = existing.memory.id;

      nowMs = TEST_NOW_MS + 21;
      await expect(
        store.createMemory({
          content: duplicateContent,
          kind: "preference",
          idempotencyKey: "memory-test:recent-candidate-duplicate",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: existing.memory.id },
      });
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("supersedes old actor preferences when adjudication is confident", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const oldContent = "Prefers Python for automation scripts.";
      const newContent = "Prefers TypeScript for automation scripts.";
      const vectors: Record<string, number[]> = {
        [oldContent]: unitEmbedding(0),
        [newContent]: cosineEmbedding(0.98),
      };
      const unrelatedContents = Array.from(
        { length: 12 },
        (_, index) => `Prefers unrelated workflow detail ${index}.`,
      );
      for (const [index, content] of unrelatedContents.entries()) {
        vectors[content] = unitEmbedding(index + 2);
      }
      const embedder = createTestEmbedder(vectors);
      const preferenceAdjudicationCalls: MemorySupersessionInput[] = [];
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => nowMs,
        supersessionDecider: {
          adjudicateSupersession(input) {
            preferenceAdjudicationCalls.push(input);
            if (input.candidate.content !== newContent) {
              return { decision: "distinct" };
            }
            const [existingMemory] = input.existingMemories;
            if (!existingMemory) {
              throw new Error("Expected an existing memory to supersede.");
            }
            return {
              decision: "supersedes_old",
              supersededIds: [existingMemory.id],
            };
          },
        },
      });

      const oldMemory = await store.createMemory({
        content: oldContent,
        kind: "preference",
        idempotencyKey: "memory-test:supersession-old",
      });

      for (const [index, content] of unrelatedContents.entries()) {
        nowMs = TEST_NOW_MS + index + 1;
        await store.createMemory({
          content,
          kind: "preference",
          idempotencyKey: `memory-test:supersession-unrelated-${index}`,
        });
      }

      preferenceAdjudicationCalls.length = 0;
      nowMs = TEST_NOW_MS + 20;
      const newMemory = await store.createMemory({
        content: newContent,
        kind: "preference",
        idempotencyKey: "memory-test:supersession-new",
      });

      expect(preferenceAdjudicationCalls).toEqual([
        expect.objectContaining({
          candidate: { content: newContent, kind: "preference" },
          existingMemories: expect.arrayContaining([
            { content: oldContent, id: oldMemory.memory.id },
          ]),
        }),
      ]);
      expect(preferenceAdjudicationCalls[0]?.existingMemories[0]).toEqual({
        content: oldContent,
        id: oldMemory.memory.id,
      });
      const activeMemories = await store.listMemories({});
      expect(activeMemories).toContainEqual(
        expect.objectContaining({
          content: newContent,
          id: newMemory.memory.id,
        }),
      );
      expect(activeMemories).not.toContainEqual(
        expect.objectContaining({ id: oldMemory.memory.id }),
      );
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(memorySqlSchema.juniorMemoryMemories.id, oldMemory.memory.id),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          supersededAtMs: TEST_NOW_MS + 20,
          supersededById: newMemory.memory.id,
        }),
      ]);
      const embeddingRows = await memoryDb(fixture)
        .select()
        .from(memorySqlSchema.juniorMemoryEmbeddings);
      expect(embeddingRows).toContainEqual(
        expect.objectContaining({ memoryId: newMemory.memory.id }),
      );
      expect(embeddingRows).not.toContainEqual(
        expect.objectContaining({ memoryId: oldMemory.memory.id }),
      );

      nowMs = TEST_NOW_MS + 2;
      await expect(
        store.createMemory({
          content: "Different content with the superseding retry key.",
          kind: "preference",
          idempotencyKey: "memory-test:supersession-new",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: newMemory.memory.id },
      });
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("keeps old preferences active when supersession is not confident", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
        supersessionDecider: {
          adjudicateSupersession() {
            return { decision: "distinct" };
          },
        },
      });

      const oldMemory = await store.createMemory({
        content: "Prefers terse PR summaries.",
        kind: "preference",
        idempotencyKey: "memory-test:supersession-distinct-old",
      });

      nowMs = TEST_NOW_MS + 1;
      const newMemory = await store.createMemory({
        content: "Prefers Slack updates in the morning.",
        kind: "preference",
        idempotencyKey: "memory-test:supersession-distinct-new",
      });

      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: newMemory.memory.id }),
        expect.objectContaining({ id: oldMemory.memory.id }),
      ]);
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(memorySqlSchema.juniorMemoryMemories.id, oldMemory.memory.id),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          supersededAtMs: null,
          supersededById: null,
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("does not supersede active preferences with immediately expired replacements", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const adjudicator: MemorySupersessionDecider = {
        adjudicateSupersession() {
          throw new Error("expired replacement should not use supersession");
        },
      };
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
        supersessionDecider: adjudicator,
      });

      const oldMemory = await store.createMemory({
        content: "Prefers Python for automation scripts.",
        kind: "preference",
        idempotencyKey: "memory-test:supersession-expired-old",
      });

      nowMs = TEST_NOW_MS + 1;
      await store.createMemory({
        content: "Prefers TypeScript for automation scripts.",
        expiresAtMs: TEST_NOW_MS,
        kind: "preference",
        idempotencyKey: "memory-test:supersession-expired-new",
      });

      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: oldMemory.memory.id }),
      ]);
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(memorySqlSchema.juniorMemoryMemories.id, oldMemory.memory.id),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          supersededAtMs: null,
          supersededById: null,
        }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("keeps conversation-scoped preferences when review suggests supersession", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
        supersessionDecider: {
          adjudicateSupersession(input) {
            const [existingMemory] = input.existingMemories;
            if (!existingMemory) {
              throw new Error("Expected an existing memory to supersede.");
            }
            return {
              decision: "supersedes_old",
              supersededIds: [existingMemory.id],
            };
          },
        },
      });

      const oldMemory = await store.createConversationMemory({
        content: "Prefers Python for automation scripts.",
        kind: "preference",
        idempotencyKey: "memory-test:supersession-conversation-old",
      });

      nowMs = TEST_NOW_MS + 1;
      const newMemory = await store.createConversationMemory({
        content: "Prefers TypeScript for automation scripts.",
        kind: "preference",
        idempotencyKey: "memory-test:supersession-conversation-new",
      });

      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: newMemory.memory.id }),
        expect.objectContaining({ id: oldMemory.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("reuses semantic knowledge duplicates without superseding knowledge", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const oldContent = "Deploy checks use the release runbook.";
      const changedContent = "Deploy checks use the release checklist.";
      const duplicateContent = "The release runbook drives deploy checks.";
      const adjudicationCalls: MemorySupersessionInput[] = [];
      const context = slackContext();
      const store = createMemoryStore(memoryDb(fixture), context, {
        now: () => nowMs,
        supersessionDecider: {
          adjudicateSupersession(input) {
            adjudicationCalls.push(input);
            const old = input.existingMemories.find(
              (memory) => memory.content === oldContent,
            );
            if (!old) {
              return { decision: "distinct" };
            }
            return input.candidate.content === duplicateContent
              ? { decision: "duplicate", duplicateId: old.id }
              : { decision: "supersedes_old", supersededIds: [old.id] };
          },
        },
      });

      const oldMemory = await store.createMemory({
        content: oldContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:knowledge-old",
      });

      nowMs = TEST_NOW_MS + 1;
      const changedMemory = await store.createMemory({
        content: changedContent,
        kind: "knowledge",
        idempotencyKey: "memory-test:knowledge-changed",
      });

      nowMs = TEST_NOW_MS + 2;
      await expect(
        store.createMemory({
          content: duplicateContent,
          kind: "knowledge",
          idempotencyKey: "memory-test:knowledge-duplicate",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: oldMemory.memory.id },
      });

      expect(adjudicationCalls.at(-1)).toMatchObject({
        candidate: { content: duplicateContent, kind: "knowledge" },
      });
      await expect(store.listMemories({})).resolves.toEqual([
        expect.objectContaining({ id: changedMemory.memory.id }),
        expect.objectContaining({ id: oldMemory.memory.id }),
      ]);
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemorySignals),
      ).resolves.toEqual([
        {
          conversationId: context.conversationId,
          idempotencyKey: "memory-test:knowledge-duplicate",
          memoryId: oldMemory.memory.id,
          observedAtMs: TEST_NOW_MS + 2,
          signal: "duplicate",
        },
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("keeps an archived memory archived when a retry reuses its write key", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(
        memoryDb(fixture),
        slackContext({ channelId: "D123" }),
        { now: () => nowMs },
      );

      const archived = await store.createMemory({
        content: "Prefers short deployment summaries.",
        kind: "preference",
        idempotencyKey: "explicit-create-archived",
      });

      nowMs = TEST_NOW_MS + 1;
      await store.archiveMemory({ id: archived.memory.id });

      nowMs = TEST_NOW_MS + 2;
      await expect(
        store.createMemory({
          content: "Prefers short deployment summaries.",
          kind: "preference",
          idempotencyKey: "explicit-create-archived",
        }),
      ).resolves.toMatchObject({
        created: false,
        memory: { id: archived.memory.id },
      });
      await expect(store.listMemories({})).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("treats expired memories as inactive for archive and recreate", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const content = "Temporarily prefers quiet deploy reminders.";
      const embedder = createTestEmbedder({ [content]: unitEmbedding(1) });
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        embedder,
        now: () => nowMs,
      });

      const expired = await store.createMemory({
        content,
        kind: "preference",
        expiresAtMs: TEST_NOW_MS + 10,
        idempotencyKey: "memory-test:expires",
      });

      nowMs = TEST_NOW_MS + 11;
      await expect(
        store.archiveMemory({ id: expired.memory.id }),
      ).rejects.toThrow("Memory was not found in the current context.");

      nowMs = TEST_NOW_MS + 12;
      const recreated = await store.createMemory({
        content,
        kind: "preference",
        idempotencyKey: "memory-test:expires",
      });

      expect(recreated).toMatchObject({
        created: true,
        memory: { content: expired.memory.content },
      });
      expect(recreated.memory.id).not.toBe(expired.memory.id);
      await expect(
        memoryDb(fixture)
          .select()
          .from(memorySqlSchema.juniorMemoryMemories)
          .where(
            eq(memorySqlSchema.juniorMemoryMemories.id, expired.memory.id),
          ),
      ).resolves.toEqual([
        expect.objectContaining({
          archiveReason: "expired",
          archivedAtMs: TEST_NOW_MS + 12,
        }),
      ]);
      await expect(
        memoryDb(fixture).select().from(memorySqlSchema.juniorMemoryEmbeddings),
      ).resolves.toEqual([
        expect.objectContaining({ memoryId: recreated.memory.id }),
      ]);
      await expect(store.searchMemories({ query: "quiet" })).resolves.toEqual([
        expect.objectContaining({ id: recreated.memory.id }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("searches active visible memories before applying the result limit", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
      });
      const target = await store.createConversationMemory({
        content: "Release cutover rehearsal is durable.",
        kind: "knowledge",
        idempotencyKey: "memory-test:search-target",
      });

      for (let index = 0; index < 205; index += 1) {
        nowMs = TEST_NOW_MS + index + 1;
        await store.createConversationMemory({
          content: `Recent unrelated memory ${index}`,
          kind: "knowledge",
          idempotencyKey: `memory-test:search-recent-${index}`,
        });
      }

      nowMs = TEST_NOW_MS + 300;
      await expect(
        store.searchMemories({ query: "cutover rehearsal" }),
      ).resolves.toEqual([expect.objectContaining({ id: target.memory.id })]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("fills the requested search limit from one healthy retrieval leg", async () => {
    const fixture = await createMemoryFixture();

    try {
      let nowMs = TEST_NOW_MS;
      // No embedder: vector leg stays empty so lexical alone must fill limit.
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => nowMs,
      });
      const ids: string[] = [];
      for (let index = 0; index < 55; index += 1) {
        nowMs = TEST_NOW_MS + index;
        const created = await store.createConversationMemory({
          content: `Deploy freeze checklist item ${index}`,
          kind: "knowledge",
          idempotencyKey: `memory-test:search-leg-fill-${index}`,
        });
        ids.push(created.memory.id);
      }

      const results = await store.searchMemories({
        limit: 50,
        query: "deploy freeze checklist",
      });
      expect(results).toHaveLength(50);
      expect(results.every((memory) => ids.includes(memory.id))).toBe(true);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("rejects hidden authority fields at the storage boundary", async () => {
    const fixture = await createMemoryFixture();

    try {
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => TEST_NOW_MS,
      });

      await expect(
        store.createMemory({
          content: "Prefers short PR summaries.",
          kind: "preference",
          idempotencyKey: "memory-test:smuggle",
          scope: "public",
          subjectKey: "slack:T123:U999",
          subjectType: "general",
        } as Parameters<typeof store.createMemory>[0]),
      ).rejects.toThrow(/Invalid input|Unrecognized key/);
      await expect(
        store.listMemories({
          actor: { platform: "local", userId: "local-user" },
        } as Parameters<typeof store.listMemories>[0]),
      ).rejects.toThrow(/Invalid input|Unrecognized key/);

      await expect(store.listMemories({})).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("rejects memory content that normalizes to empty text", async () => {
    const fixture = await createMemoryFixture();

    try {
      const store = createMemoryStore(memoryDb(fixture), slackContext(), {
        now: () => TEST_NOW_MS,
      });

      await expect(
        store.createMemory({
          content: " \n\t ",
          kind: "preference",
          idempotencyKey: "memory-test:empty-content",
        }),
      ).rejects.toThrow("Memory content is required.");
      await expect(store.listMemories({})).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("rejects unsupported enum-like values at the storage boundary", async () => {
    const fixture = await createMemoryFixture();

    try {
      await expect(
        fixture.execute(
          `
INSERT INTO junior_memory_memories (
  id,
  scope,
  scope_key,
  type,
  subject_type,
  subject_key,
  content,
  source_platform,
  source_key,
  observed_at_ms,
  created_at_ms
) VALUES (
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
)
`,
          [
            "mem_invalid_enum",
            "workspace",
            "slack:T123:U123",
            "knowledge",
            "general",
            null,
            "Unsupported scope value.",
            "slack",
            "slack:T123:C123:1718800000.000000",
            TEST_NOW_MS,
            TEST_NOW_MS,
          ],
        ),
      ).rejects.toThrow("violates check constraint");
    } finally {
      await fixture.close();
    }
  }, 15_000);
});
