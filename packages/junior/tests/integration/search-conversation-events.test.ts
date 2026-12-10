import { turnBehavior } from "@/conversations/kind-behavior";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  createWebSource,
  type PluginEmbedder,
} from "@sentry/junior-plugin-api";
import {
  recordWebConversationActivity,
  webActorFromUser,
} from "@/conversations/web-input";
import { embedConversationEvents } from "@/conversations/event-embedding";
import { storeConversationEventLexemes } from "@/conversations/event-lexemes";
import { createSearchConversationEventsTool } from "@/chat/tools/search-conversation-events";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  juniorConversationEventEmbeddings,
  juniorConversationEvents,
} from "@/db/schema";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

/** The database of the test's app. */
const appDb = () => testApp().sql.db();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const CURRENT_CONVERSATION_ID = "slack:C123:1700000000.100000";

function context(): ToolRuntimeContext {
  return {
    app: testApp(),
    turnTools: rootTurnTools,
    conversationId: CURRENT_CONVERSATION_ID,
    destination: {
      platform: "slack",
      teamId: "T123",
      channelId: "C123",
    },
    location: {
      id: "location:T123:C123",
      provider: "slack",
      teamId: "T123",
      channelId: "C123",
      threadTs: "1700000000.100000",
    },
    source: { kind: "scheduled_automation" },
    egress: {
      async fetch() {
        return new Response("ok");
      },
    },
    workspace: {} as ToolRuntimeContext["workspace"],
  };
}

/** Tool context of a Turn in a web Conversation. */
function webContext(conversationId: string): ToolRuntimeContext {
  return {
    app: testApp(),
    turnTools: rootTurnTools,
    conversationId,
    destination: { platform: "local", conversationId },
    source: createWebSource(conversationId),
    egress: context().egress,
    workspace: {} as ToolRuntimeContext["workspace"],
  };
}

async function executeTool(
  input: Record<string, unknown>,
  toolContext: ToolRuntimeContext = context(),
  options: { embedder?: PluginEmbedder } = {},
) {
  const tool = createSearchConversationEventsTool(toolContext, options);
  if (!tool.execute || !tool.prepareArguments) {
    throw new Error("tool execute or prepareArguments missing");
  }
  return await tool.execute(tool.prepareArguments(input), {});
}

async function recordSlackConversation(args: {
  channelId: string;
  conversationId: string;
  nowMs?: number;
  teamId?: string;
  visibility: "private" | "public";
}) {
  await testApp().stores.conversations.recordActivity({
    conversationId: args.conversationId,
    destination: {
      platform: "slack",
      teamId: args.teamId ?? "T123",
      channelId: args.channelId,
    },
    nowMs: args.nowMs ?? 1,
    source: "slack",
    visibility: args.visibility,
  });
}

// The fake embedding model puts text about one topic on one axis, so a query
// matches an event by meaning without a shared word.
const TOPICS = [/pull request|getsentry\/junior#\d+/i, /lease/i];
function topicVector(text: string): number[] {
  return [...TOPICS.map((topic) => (topic.test(text) ? 1 : 0)), 0.01];
}
const embedder: PluginEmbedder = {
  model: "test-embedding",
  provider: "test",
  async embedTexts({ texts }) {
    // Like the real embedder, which trims each text.
    if (texts.some((text) => text.trim() === "")) {
      throw new Error("Embedding input is empty");
    }
    return {
      dimensions: TOPICS.length + 1,
      model: "test-embedding",
      provider: "test",
      vectors: texts.map(topicVector),
    };
  },
};

describe("searchConversationEvents", () => {
  it("queries bounded stored events and omits replacement history", async () => {
    await recordSlackConversation({
      channelId: "C123",
      conversationId: CURRENT_CONVERSATION_ID,
      visibility: "public",
    });
    const events = testApp().stores.events;
    await events.append(CURRENT_CONVERSATION_ID, [
      {
        createdAtMs: 1,
        data: {
          type: "message",
          messageId: "m-1",
          role: "user",
          text: "first",
        },
      },
      {
        createdAtMs: 2,
        data: {
          type: "message",
          messageId: "m-2",
          role: "assistant",
          text: "second",
        },
      },
    ]);
    await events.replaceHistory(CURRENT_CONVERSATION_ID, {
      createdAtMs: 3,
      data: {
        type: "compaction",
        modelId: "test/model",
        replacementHistory: [
          {
            item: {
              type: "user_message",
              content: [],
              timestamp: 3,
              provenance: { authority: "context" },
            },
          },
        ],
      },
    });

    const page = await executeTool({
      conversation_id: CURRENT_CONVERSATION_ID,
      after_seq: 0,
      limit: 2,
    });

    expect(page).toMatchObject({
      conversation_id: CURRENT_CONVERSATION_ID,
      has_older: true,
      has_newer: false,
      events: [
        { seq: 1, type: "message", role: "assistant", text: "second" },
        {
          seq: 2,
          type: "compaction",
          data: { replacement_history_count: 1 },
        },
      ],
    });
    expect(page.events[1]).not.toMatchObject({
      data: { replacementHistory: expect.anything() },
    });

    await expect(
      executeTool({
        after_seq: 0,
        limit: 2,
      }),
    ).resolves.toMatchObject({
      conversation_id: CURRENT_CONVERSATION_ID,
      events: [
        { seq: 1, type: "message", role: "assistant", text: "second" },
        {
          seq: 2,
          type: "compaction",
          data: { replacement_history_count: 1 },
        },
      ],
    });
    await expect(
      executeTool({
        conversation_id: null,
        after_seq: 0,
        limit: 2,
      }),
    ).resolves.toMatchObject({
      conversation_id: CURRENT_CONVERSATION_ID,
      events: [
        { seq: 1, type: "message", role: "assistant", text: "second" },
        {
          seq: 2,
          type: "compaction",
          data: { replacement_history_count: 1 },
        },
      ],
    });

    await expect(
      executeTool({
        conversation_id: CURRENT_CONVERSATION_ID,
        before_seq: 2,
        limit: 1,
      }),
    ).resolves.toMatchObject({
      events: [{ seq: 1 }],
      has_older: true,
      has_newer: true,
    });
    // Bounds past the int4 seq column fail as fixable input errors.
    for (const bound of ["after_seq", "before_seq"]) {
      await expect(
        executeTool({
          conversation_id: CURRENT_CONVERSATION_ID,
          [bound]: Number.MAX_SAFE_INTEGER,
        }),
      ).rejects.toThrow(`Invalid tool arguments: ${bound}`);
    }
    await expect(
      executeTool({
        conversation_id: CURRENT_CONVERSATION_ID,
        after_seq: 0,
        limit: 1,
      }),
    ).resolves.toMatchObject({
      events: [{ seq: 1 }],
      has_older: true,
      has_newer: true,
    });

    await events.append(CURRENT_CONVERSATION_ID, [
      {
        createdAtMs: 4,
        data: {
          type: "tool_result",
          toolCallId: "tool-1",
          toolName: "oversized",
          isError: false,
          content: [{ type: "text", text: "x".repeat(20_000) }],
          timestamp: 4,
        },
      },
    ]);
    const oversized = await executeTool({
      conversation_id: CURRENT_CONVERSATION_ID,
      types: ["tool_result"],
    });

    // Cut text says how much is left and gives the call that reads it.
    expect(oversized.events).toEqual([
      {
        seq: 3,
        created_at: expect.any(String),
        type: "tool_result",
        tool_call_id: "tool-1",
        tool_name: "oversized",
        text: `${"x".repeat(2_000)}…[+18,000 chars: readConversationEvent({"seq":3,"offset":2000})]`,
      },
    ]);

    // Agent history shows its text, not reasoning, signatures, usage, or
    // runtime context.
    await events.append(CURRENT_CONVERSATION_ID, [
      {
        createdAtMs: 5,
        data: {
          type: "user_message",
          content: [
            {
              type: "text",
              text: "<runtime-turn-context>skills</runtime-turn-context>",
            },
            {
              type: "text",
              text: "<current-instruction>Why did CI fail?</current-instruction>",
            },
          ],
          timestamp: 5,
          provenance: { authority: "instruction" },
        },
      },
      {
        createdAtMs: 6,
        data: {
          type: "assistant_message",
          content: [
            {
              type: "thinking",
              thinking: "Check the logs.",
              thinkingSignature: "s".repeat(500),
            },
            { type: "text", text: `Reading the CI log. ${"z".repeat(2_000)}` },
            {
              type: "toolCall",
              id: "call-2",
              name: "bash",
              arguments: { command: "cat ci.log", stdin: "y".repeat(300) },
              thoughtSignature: "t".repeat(500),
            },
          ],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "claude-test",
          usage: { input: 10, output: 5, totalTokens: 15 },
          stopReason: "toolUse",
          timestamp: 6,
        },
      },
      {
        createdAtMs: 7,
        data: {
          type: "tool_result",
          toolCallId: "call-2",
          toolName: "bash",
          isError: true,
          content: [{ type: "text", text: "No such file" }],
          timestamp: 7,
        },
      },
    ]);
    const history = await executeTool({
      conversation_id: CURRENT_CONVERSATION_ID,
      after_seq: 3,
    });
    // Tool calls keep their id and shape. This text is not the text that
    // readConversationEvent reads, so its call has no offset.
    const readAgentMessage = 'readConversationEvent({"seq":5})';
    expect(history.events).toEqual([
      {
        seq: 4,
        created_at: expect.any(String),
        type: "user_message",
        text: "<current-instruction>Why did CI fail?</current-instruction>",
      },
      {
        seq: 5,
        created_at: expect.any(String),
        type: "assistant_message",
        text: `Reading the CI log. ${"z".repeat(1_980)}…[+20 chars: ${readAgentMessage}]`,
        tool_calls: [
          {
            id: "call-2",
            name: "bash",
            arguments: {
              command: "cat ci.log",
              stdin: `${"y".repeat(200)}…[+100 chars: ${readAgentMessage}]`,
            },
          },
        ],
      },
      {
        seq: 6,
        created_at: expect.any(String),
        type: "tool_result",
        tool_call_id: "call-2",
        tool_name: "bash",
        is_error: true,
        text: "No such file",
      },
    ]);
  });

  it("finds history that compaction replaced by words and by meaning", async () => {
    await recordSlackConversation({
      channelId: "C123",
      conversationId: CURRENT_CONVERSATION_ID,
      visibility: "public",
    });
    const events = testApp().stores.events;
    const filler = "worker 3 ok\n".repeat(2_000);
    await events.append(CURRENT_CONVERSATION_ID, [
      {
        createdAtMs: 1,
        data: {
          type: "user_message",
          content: [
            {
              type: "text",
              text: "<runtime-turn-context>dashboard skills</runtime-turn-context>",
            },
            // Text cut inside an emoji keeps half of its surrogate pair,
            // which Postgres jsonb rejects.
            {
              type: "text",
              text: `Why does the queue test fail? ${"\u{1F600}".slice(0, 1)}`,
            },
          ],
          timestamp: 1,
          provenance: { authority: "instruction" },
        },
      },
      {
        createdAtMs: 2,
        data: {
          type: "assistant_message",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "bash",
              arguments: { command: "cat logs/ci-7421.log", attempt: 7733 },
            },
          ],
          timestamp: 2,
        },
      },
      {
        createdAtMs: 3,
        data: {
          type: "tool_result",
          toolCallId: "call-1",
          toolName: "bash",
          isError: false,
          content: [
            {
              type: "text",
              text: `${filler}lease token mismatch at packages/junior/src/chat/queue/lease.ts:42\n${filler}`,
            },
          ],
          timestamp: 3,
        },
      },
      {
        createdAtMs: 4,
        data: {
          type: "message",
          messageId: "m-fix",
          role: "assistant",
          text: "Opened getsentry/junior#4821 with the fix.",
        },
      },
    ]);
    await events.replaceHistory(CURRENT_CONVERSATION_ID, {
      createdAtMs: 5,
      data: {
        type: "compaction",
        modelId: "test/model",
        replacementHistory: [],
      },
    });

    // A file name matches inside a path, and the excerpt shows the line.
    const byPath = await executeTool({ query: "lease.ts" });
    expect(byPath.events[0]).toEqual({
      seq: 2,
      created_at: expect.any(String),
      type: "tool_result",
      tool_call_id: "call-1",
      tool_name: "bash",
      excerpt: expect.stringContaining(
        "lease token mismatch at packages/junior/src/chat/queue/lease.ts:42",
      ),
    });
    expect(byPath).not.toHaveProperty("has_older");
    await expect(executeTool({ query: "ci-7421.log" })).resolves.toMatchObject({
      events: [{ seq: 1, type: "assistant_message" }],
    });
    // A number inside a file name matches on its own.
    await expect(executeTool({ query: "7421" })).resolves.toMatchObject({
      events: [{ seq: 1, type: "assistant_message" }],
    });
    await expect(executeTool({ query: "7733" })).resolves.toMatchObject({
      events: [{ seq: 1, type: "assistant_message" }],
    });
    await expect(executeTool({ query: "4821" })).resolves.toMatchObject({
      events: [
        { seq: 3, excerpt: "Opened getsentry/junior#4821 with the fix." },
      ],
    });
    // Runtime context is not searchable text.
    await expect(executeTool({ query: "dashboard" })).resolves.toMatchObject({
      events: [],
    });
    await expect(
      executeTool({ query: "lease.ts", types: ["message"] }),
    ).resolves.toMatchObject({ events: [] });

    // Without vectors, a query with no shared word finds nothing.
    await expect(
      executeTool({ query: "pull request" }, context(), {
        embedder,
      }),
    ).resolves.toMatchObject({ events: [] });
    // An event gets a vector after its lexemes are stored.
    await expect(
      embedConversationEvents(appDb(), embedder, CURRENT_CONVERSATION_ID),
    ).resolves.toBe(0);
    await expect(
      storeConversationEventLexemes(appDb(), CURRENT_CONVERSATION_ID),
    ).resolves.toBe(4);
    await expect(
      storeConversationEventLexemes(appDb(), CURRENT_CONVERSATION_ID),
    ).resolves.toBe(0);
    await expect(
      embedConversationEvents(appDb(), embedder, CURRENT_CONVERSATION_ID),
    ).resolves.toBe(4);
    await expect(
      embedConversationEvents(appDb(), embedder, CURRENT_CONVERSATION_ID),
    ).resolves.toBe(0);
    // Events past the meaning floor are not results.
    const byMeaning = await executeTool({ query: "pull request" }, context(), {
      embedder,
    });
    expect(byMeaning.events.map((event) => event.seq)).toEqual([3]);
    // A vector of another model and size does not break the search.
    await appDb()
      .update(juniorConversationEventEmbeddings)
      .set({ dimensions: 2, embedding: [1, 0], model: "other-embedding" })
      .where(eq(juniorConversationEventEmbeddings.seq, 1));
    const mixedSizes = await executeTool({ query: "pull request" }, context(), {
      embedder,
    });
    expect(mixedSizes.events[0]).toMatchObject({ seq: 3 });
    await expect(
      embedConversationEvents(appDb(), embedder, CURRENT_CONVERSATION_ID),
    ).resolves.toBe(1);

    // Stored lexemes give the same matches. Newer events without stored
    // lexemes stay searchable, and an event without text gets empty ones.
    await events.append(CURRENT_CONVERSATION_ID, [
      {
        createdAtMs: 6,
        data: {
          type: "user_message",
          content: [
            {
              type: "text",
              text: "<runtime-turn-context>queue</runtime-turn-context>",
            },
          ],
          timestamp: 6,
          provenance: { authority: "instruction" },
        },
      },
      {
        createdAtMs: 7,
        data: {
          type: "message",
          messageId: "m-retry",
          role: "assistant",
          text: "Retried the lease fix in getsentry/junior#4822.",
        },
      },
      {
        createdAtMs: 8,
        data: {
          type: "message",
          messageId: "m-blank",
          role: "assistant",
          text: "\n\t\n",
        },
      },
      {
        createdAtMs: 9,
        data: {
          type: "message",
          messageId: "m-no-break-space",
          role: "assistant",
          text: "\u00a0",
        },
      },
    ]);
    await expect(executeTool({ query: "lease.ts" })).resolves.toMatchObject({
      events: [{ seq: 2 }],
    });
    await expect(executeTool({ query: "dashboard" })).resolves.toMatchObject({
      events: [],
    });
    await expect(executeTool({ query: "4822" })).resolves.toMatchObject({
      events: [{ seq: 6 }],
    });
    await expect(
      storeConversationEventLexemes(appDb(), CURRENT_CONVERSATION_ID),
    ).resolves.toBe(4);
    await expect(executeTool({ query: "4822" })).resolves.toMatchObject({
      events: [{ seq: 6 }],
    });
    // Text that trims to nothing is not embedded and does not stop the rest.
    await expect(
      embedConversationEvents(appDb(), embedder, CURRENT_CONVERSATION_ID),
    ).resolves.toBe(1);

    // The input of the running Turn is in the model context already, so a
    // search in that Turn does not return it.
    await events.append(CURRENT_CONVERSATION_ID, [
      {
        createdAtMs: 10,
        data: {
          type: "message",
          messageId: "m-ask",
          role: "user",
          text: "Which lease.ts line failed?",
        },
      },
      {
        createdAtMs: 11,
        data: {
          type: "turn_started",
          turnId: "turn-ask",
          inputMessageIds: ["m-ask"],
          surface: "slack",
        },
      },
      {
        createdAtMs: 12,
        data: {
          type: "user_message",
          content: [{ type: "text", text: "Which lease.ts line failed?" }],
          timestamp: 12,
          provenance: { authority: "instruction" },
        },
      },
    ]);
    const withInput = await executeTool({ query: "lease.ts" });
    expect(
      withInput.events.map((event) => event.seq).sort((a, b) => a - b),
    ).toEqual([2, 9, 11]);
    await expect(
      executeTool({ query: "lease.ts" }, { ...context(), turnId: "turn-ask" }),
    ).resolves.toMatchObject({ events: [{ seq: 2 }] });

    // More events without text than one embedding batch do not end the run
    // before the older events that have text.
    await events.append(
      CURRENT_CONVERSATION_ID,
      Array.from({ length: 40 }, (_, index) => ({
        createdAtMs: 13 + index,
        data: {
          type: "message" as const,
          messageId: `m-blank-${index}`,
          role: "assistant" as const,
          text: "\n",
        },
      })),
    );
    await storeConversationEventLexemes(appDb(), CURRENT_CONVERSATION_ID);
    await expect(
      embedConversationEvents(appDb(), embedder, CURRENT_CONVERSATION_ID),
    ).resolves.toBe(2);
  });

  it("omits replacement history from unknown event versions", async () => {
    await recordSlackConversation({
      channelId: "C123",
      conversationId: CURRENT_CONVERSATION_ID,
      visibility: "public",
    });
    await appDb()
      .insert(juniorConversationEvents)
      .values({
        conversationId: CURRENT_CONVERSATION_ID,
        seq: 0,
        historyVersion: 1,
        schemaVersion: 99,
        type: "handoff",
        payload: {
          modelId: "future/model",
          replacementHistory: [{ message: { role: "user" } }],
        },
        createdAt: new Date(1),
      });

    const page = await executeTool({
      conversation_id: CURRENT_CONVERSATION_ID,
    });

    expect(page.events).toEqual([
      expect.objectContaining({
        type: "unknown",
        data: {
          originalType: "handoff",
          payload: {
            modelId: "future/model",
            replacement_history_count: 1,
          },
        },
      }),
    ]);
  });

  it("exposes public conversations of every surface and isolates private ones", async () => {
    await recordSlackConversation({
      channelId: "C123",
      conversationId: CURRENT_CONVERSATION_ID,
      visibility: "public",
    });
    const publicConversationId = "slack:C999:1700000000.200000";
    await recordSlackConversation({
      channelId: "C999",
      conversationId: publicConversationId,
      visibility: "public",
    });
    const otherWorkspaceConversationId = "slack:C888:1700000000.250000";
    await recordSlackConversation({
      channelId: "C888",
      conversationId: otherWorkspaceConversationId,
      teamId: "T999",
      visibility: "public",
    });
    const webActor = webActorFromUser({
      displayName: "Ana",
      email: "ana@example.com",
      id: "user-ana",
    });
    const publicWebConversationId = "local:web:public-events";
    const privateWebConversationId = "local:web:private-events";
    await recordWebConversationActivity(testApp(), {
      actor: webActor,
      conversationId: publicWebConversationId,
      nowMs: 1,
      rootVisibility: "public",
    });
    await recordWebConversationActivity(testApp(), {
      actor: webActor,
      conversationId: privateWebConversationId,
      nowMs: 1,
      rootVisibility: "private",
    });
    const turnStarted = [
      {
        createdAtMs: 1,
        data: {
          type: "turn_started" as const,
          turnId: "turn-1",
          inputMessageIds: ["m-1"],
          surface: "slack" as const,
        },
      },
    ];
    for (const conversationId of [
      CURRENT_CONVERSATION_ID,
      publicConversationId,
      otherWorkspaceConversationId,
      publicWebConversationId,
    ]) {
      await testApp().stores.events.append(conversationId, turnStarted);
    }

    // Public is public: a Slack requester reads public Slack Conversations
    // of any workspace and public web Conversations.
    for (const conversationId of [
      publicConversationId,
      otherWorkspaceConversationId,
      publicWebConversationId,
    ]) {
      await expect(
        executeTool({
          conversation_id: conversationId,
          types: ["turn_started"],
        }),
      ).resolves.toMatchObject({
        events: [{ type: "turn_started" }],
      });
    }
    // The read-back call of another Conversation's event names it.
    await testApp().stores.events.append(publicConversationId, [
      {
        createdAtMs: 2,
        data: {
          type: "message",
          messageId: "m-long",
          role: "assistant",
          text: "w".repeat(2_001),
        },
      },
    ]);
    await expect(
      executeTool({
        conversation_id: publicConversationId,
        types: ["message"],
      }),
    ).resolves.toMatchObject({
      events: [
        {
          text: `${"w".repeat(2_000)}…[+1 chars: readConversationEvent(${JSON.stringify({ conversation_id: publicConversationId, seq: 1, offset: 2_000 })})]`,
        },
      ],
    });
    // A web requester reads public Slack Conversations.
    await expect(
      executeTool(
        { conversation_id: CURRENT_CONVERSATION_ID, types: ["turn_started"] },
        webContext(publicWebConversationId),
      ),
    ).resolves.toMatchObject({
      events: [{ type: "turn_started" }],
    });

    const privateConversationId = "slack:D999:1700000000.300000";
    await recordSlackConversation({
      channelId: "D999",
      conversationId: privateConversationId,
      visibility: "private",
    });
    // A private Conversation stays isolated from every other surface.
    await expect(
      executeTool({ conversation_id: privateConversationId }),
    ).rejects.toThrow(
      `Conversation events are not accessible: ${privateConversationId}`,
    );
    await expect(
      executeTool({ conversation_id: privateWebConversationId, query: "x" }),
    ).rejects.toThrow(
      `Conversation events are not accessible: ${privateWebConversationId}`,
    );
    await expect(
      executeTool(
        { conversation_id: privateConversationId },
        webContext(publicWebConversationId),
      ),
    ).rejects.toThrow(
      `Conversation events are not accessible: ${privateConversationId}`,
    );
    // Another Conversation in the same private channel or DM has the same
    // audience, so it reads the private Conversation.
    const privateNeighborId = "slack:D999:1700000000.350000";
    await recordSlackConversation({
      channelId: "D999",
      conversationId: privateNeighborId,
      visibility: "private",
    });
    await testApp().stores.events.append(privateConversationId, turnStarted);
    await expect(
      executeTool(
        { conversation_id: privateConversationId, types: ["turn_started"] },
        { ...context(), conversationId: privateNeighborId },
      ),
    ).resolves.toMatchObject({
      events: [{ type: "turn_started" }],
    });
    // A missing Conversation gets the same error as a private one.
    const missingConversationId = "slack:C404:1700000000.400000";
    await expect(
      executeTool({ conversation_id: missingConversationId }),
    ).rejects.toThrow(
      `Conversation events are not accessible: ${missingConversationId}`,
    );
  });
});
