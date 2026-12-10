import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import {
  forkConversationResponseSchema,
  conversationDetailReportSchema,
  versionsSchema,
} from "@/api/schema";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { openConversationProjection } from "@/conversations/projection";
import { historyItemFromPiMessage } from "@/core/history/items";
import { contextProvenance } from "@/conversations/provenance";
import { createTurnLifecycle } from "@/conversations/turn-lifecycle";
import { purgeConversationTree } from "@/conversations/sql/purge";
import { createReadConversationEventTool } from "@/chat/tools/read-conversation-event";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { HistoryBaseMissingError, loadModelSession } from "@/core/history/base";
import { loadAgentHistory } from "@/core/history/read";
import { loadPluginPromptHistory } from "@/chat/plugins/prompt-history";
import { memoryRecallContextSchema } from "@/chat/memory/recall";
import { MEMORY_REGISTRATION_NAME } from "@/chat/memory/registration";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import { eq } from "drizzle-orm";
import { useAppContext } from "../../../fixtures/app-context";
import { runEventSearchHeartbeat } from "../../../fixtures/conversation-work";
import { readUnindexedEventTypes } from "../../../fixtures/event-search";

const testApp = useAppContext();

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error("Missing test viewer");
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return app;
}

const OWNER_EMAIL = "owner@example.com";

/** A stored assistant message, as a completed model call leaves it. */
function assistantMessage(
  content: AssistantMessage["content"] | string,
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content:
      typeof content === "string" ? [{ type: "text", text: content }] : content,
    api: "anthropic-messages",
    provider: "vercel-ai-gateway",
    model: "test-model",
    stopReason,
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

/** Store one answered web turn and return its delivered reply id. */
async function storeAnsweredTurn(
  conversationId: string,
  args: {
    answer: string;
    question: string;
    turn: string;
    visibility?: "private" | "public";
    /** A memory that recall adds to the Turn's prompt. */
    recalledMemoryId?: string;
    /** A provider whose sign-in completed before the reply. */
    signedInProvider?: string;
  },
): Promise<string> {
  const store = testApp().stores.conversations;
  if (!(await store.get({ conversationId }))) {
    await store.recordActivity({
      conversationId,
      destination: { platform: "local", conversationId },
      actor: { email: OWNER_EMAIL },
      source: "web",
      visibility: args.visibility ?? "private",
    });
  }
  const events = testApp().stores.events;
  const lifecycle = createTurnLifecycle(testApp());
  const turnId = `turn_${args.turn}`;
  const replyId = `${turnId}:assistant:1`;
  await events.append(conversationId, [
    {
      createdAtMs: Date.now(),
      data: {
        type: "message",
        messageId: `${args.turn}-question`,
        role: "user",
        text: args.question,
      },
    },
  ]);
  await lifecycle.start({
    conversationId,
    createdAtMs: Date.now(),
    inputMessageIds: [`${args.turn}-question`],
    surface: "api",
    turnId,
  });
  if (args.recalledMemoryId) {
    await events.append(conversationId, [
      {
        createdAtMs: Date.now(),
        data: {
          type: "turn_context",
          turnId,
          pluginName: MEMORY_REGISTRATION_NAME,
          kind: "recall",
          version: 1,
          content: {
            memories: [
              {
                id: args.recalledMemoryId,
                content: `Memory ${args.recalledMemoryId}.`,
                observedAtMs: Date.now(),
                scope: "personal",
                kind: "knowledge",
              },
            ],
          },
        },
      },
    ]);
  }
  if (args.signedInProvider) {
    await events.append(conversationId, [
      {
        createdAtMs: Date.now(),
        data: {
          type: "authorization_completed",
          kind: "mcp",
          provider: args.signedInProvider,
          actorId: OWNER_EMAIL,
          authorizationId: `auth_${args.turn}`,
        },
      },
    ]);
  }
  await events.append(conversationId, [
    {
      createdAtMs: Date.now(),
      idempotencyKey: `message:${replyId}:agent`,
      data: historyItemFromPiMessage(
        assistantMessage(args.answer),
        contextProvenance,
      ),
    },
    {
      createdAtMs: Date.now(),
      data: {
        type: "message",
        messageId: replyId,
        role: "assistant",
        text: args.answer,
      },
    },
  ]);
  await lifecycle.complete({
    conversationId,
    createdAtMs: Date.now(),
    outcome: "success",
    turnId,
  });
  return replyId;
}

/** The memories that recall finds already in the model history. */
async function recalledMemoryIds(conversationId: string) {
  const history = await loadPluginPromptHistory(testApp(), {
    conversationId,
    pluginName: MEMORY_REGISTRATION_NAME,
  });
  return {
    startedAtMs: history.startedAtMs,
    ids: history.contexts.flatMap((context) =>
      memoryRecallContextSchema
        .parse(context.content)
        .memories.map((memory) => memory.id),
    ),
  };
}

function forkRequest(messageId: string, idempotencyKey = "fork-1") {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messageId,
      idempotencyKey,
      quickQuestion: { quote: "the option" },
    }),
  };
}

/** Messages and Turns, as the transcript and event log show them. */
function visibleEvents(detail: { events: Array<{ data: unknown }> }) {
  return detail.events.flatMap(({ data }) => {
    const event = data as { type: string; role?: string; text?: string };
    if (event.type === "message") return [`${event.role}: ${event.text}`];
    if (event.type === "turn_lifecycle") return ["turn"];
    return [];
  });
}

describe("Quick question forks", () => {
  it("forks a delivered reply once and preserves its old history version", async () => {
    const source = "local:web:fork-source";
    const reply = await storeAnsweredTurn(source, {
      question: "Remember the blue option.",
      answer: "First answer: https://example.com/blue",
      turn: "source",
      recalledMemoryId: "memory-blue",
      signedInProvider: "linear",
    });
    const events = testApp().stores.events;
    const original = await openConversationProjection(testApp(), {
      conversationId: source,
    });
    // A newer compaction must not leak later knowledge into an earlier fork.
    await events.replaceHistory(source, {
      createdAtMs: Date.now(),
      data: {
        type: "compaction",
        modelId: "test-model",
        replacementHistory: [
          {
            item: {
              type: "user_message",
              provenance: contextProvenance,
              content: [
                {
                  type: "text",
                  text: "Later knowledge, not part of the fork.",
                },
              ],
              timestamp: Date.now(),
            },
          },
        ],
      },
    });
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ title: "Blue option plan" })
      .where(eq(juniorConversations.conversationId, source));
    const app = await authenticatedApi(OWNER_EMAIL);
    const url = `/api/conversations/${encodeURIComponent(source)}/forks`;
    const responses = await Promise.all([
      app.request(url, forkRequest(reply)),
      app.request(url, forkRequest(reply)),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const results = await Promise.all(
      responses.map(async (response) =>
        forkConversationResponseSchema.parse(await response.json()),
      ),
    );
    const forkId = results[0]!.conversationId;
    expect(results[1]!.conversationId).toBe(forkId);
    // The fork stores a History base and its note, not the source rows.
    expect(
      (await events.loadHistory(forkId)).map((event) => event.data.type),
    ).toEqual(["history_base", "user_message"]);
    // The event search index takes in the fork's note.
    const unindexed = () => readUnindexedEventTypes(testApp().sql.db(), forkId);
    await expect(unindexed()).resolves.toEqual(["user_message"]);
    await runEventSearchHeartbeat(testApp());
    await expect(unindexed()).resolves.toEqual([]);
    const projection = await openConversationProjection(testApp(), {
      conversationId: forkId,
    });
    // The model reads the source's prompt, with its sign-in note, so the
    // fork's requests start with the source's cached prefix.
    expect(JSON.stringify(original.messages)).toContain("linear is connected");
    expect(projection.messages.slice(0, original.messages.length)).toEqual(
      original.messages,
    );
    expect(projection.messages).toHaveLength(original.messages.length + 1);
    // Its model requests use the source's session, on both Turn engines.
    await expect(loadModelSession(testApp().sql, forkId)).resolves.toBe(source);
    await expect(
      loadAgentHistory({ executor: testApp().sql }, forkId, new Set()),
    ).resolves.toMatchObject({ session: source });
    // Recall sees the memories in the inherited history, so it does not add
    // them again.
    await expect(recalledMemoryIds(forkId)).resolves.toEqual({
      startedAtMs: undefined,
      ids: ["memory-blue"],
    });
    // The fork reads an inherited event by its seq, as a cleared tool result
    // names it.
    const replyEvent = await events.loadByIdempotencyKey(
      source,
      `message:${reply}:agent`,
    );
    await expect(
      createReadConversationEventTool({
        app: testApp(),
        conversationId: forkId,
      } as ToolRuntimeContext).execute!({ seq: replyEvent!.seq }, {}),
    ).resolves.toMatchObject({
      conversation_id: forkId,
      seq: replyEvent!.seq,
      type: "assistant_message",
      text: expect.stringContaining("First answer"),
    });
    const [row] = await testApp()
      .sql.db()
      .select()
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, forkId));
    expect(row).toMatchObject({
      forkedFromConversationId: source,
      rootConversationId: forkId,
      parentConversationId: null,
      executionStatus: "idle",
    });
    const readDetail = async (id: string) =>
      conversationDetailReportSchema.parse(
        await (
          await app.request(`/api/conversations/${encodeURIComponent(id)}`)
        ).json(),
      );
    const detail = await readDetail(forkId);
    expect(detail).toMatchObject({
      isParticipant: true,
      forkedFromConversationId: source,
      forkedFromTitle: "Blue option plan",
    });
    expect(detail.modelUsage).toBeUndefined();
    // The transcript and event log show only the fork's own rows.
    expect(visibleEvents(detail)).toEqual([]);

    // A fork of the fork reads both bases and writes its own note.
    const forkReply = await storeAnsweredTurn(forkId, {
      question: "Try the green option instead.",
      answer: "Independent answer.",
      turn: "fork",
      recalledMemoryId: "memory-green",
    });
    const nested = forkConversationResponseSchema.parse(
      await (
        await app.request(
          `/api/conversations/${encodeURIComponent(forkId)}/forks`,
          forkRequest(forkReply, "fork-2"),
        )
      ).json(),
    );
    const nestedHistory = await events.loadHistory(nested.conversationId);
    expect(nestedHistory.at(-1)?.idempotencyKey).toBe("fork:note");
    expect(
      nestedHistory.filter((event) => event.idempotencyKey === "fork:note"),
    ).toHaveLength(1);
    expect(
      (await readDetail(nested.conversationId)).modelUsage,
    ).toBeUndefined();
    const forkProjection = await openConversationProjection(testApp(), {
      conversationId: forkId,
    });
    const nestedProjection = await openConversationProjection(testApp(), {
      conversationId: nested.conversationId,
    });
    expect(
      nestedProjection.messages.slice(0, forkProjection.messages.length),
    ).toEqual(forkProjection.messages);
    expect(nestedProjection.messages).toHaveLength(
      forkProjection.messages.length + 1,
    );
    await expect(recalledMemoryIds(nested.conversationId)).resolves.toEqual({
      startedAtMs: undefined,
      ids: ["memory-blue", "memory-green"],
    });
    // A fork of a fork continues the session of the first source.
    await expect(
      loadModelSession(testApp().sql, nested.conversationId),
    ).resolves.toBe(source);

    // A fork after the compaction reads the compacted history.
    const laterReply = await storeAnsweredTurn(source, {
      question: "Now compare the red option.",
      answer: "Second answer.",
      turn: "later",
      recalledMemoryId: "memory-red",
    });
    const later = forkConversationResponseSchema.parse(
      await (await app.request(url, forkRequest(laterReply, "fork-3"))).json(),
    );
    const current = await openConversationProjection(testApp(), {
      conversationId: source,
    });
    const laterProjection = await openConversationProjection(testApp(), {
      conversationId: later.conversationId,
    });
    expect(laterProjection.messages.slice(0, current.messages.length)).toEqual(
      current.messages,
    );
    expect(JSON.stringify(laterProjection.messages)).toContain(
      "Later knowledge",
    );
    // The compaction replaced the earlier recall, and starts this history.
    const compaction = await events.loadLatestEventOfTypes(source, [
      "compaction",
    ]);
    await expect(recalledMemoryIds(later.conversationId)).resolves.toEqual({
      startedAtMs: compaction!.createdAtMs,
      ids: ["memory-red"],
    });

    // The fork's own History replacement starts a prompt of its own.
    await events.replaceHistory(later.conversationId, {
      createdAtMs: Date.now(),
      data: {
        type: "compaction",
        modelId: "test-model",
        replacementHistory: [],
      },
    });
    await expect(
      loadModelSession(testApp().sql, later.conversationId),
    ).resolves.toBe(later.conversationId);

    // A purge keeps a source while its Quick questions read it.
    await expect(
      purgeConversationTree(testApp(), {
        rootConversationId: source,
        nowMs: Date.now(),
      }),
    ).resolves.toEqual({ purged: false, conversations: 0 });
    // Without its source history, a fork does not run with part of it.
    await testApp()
      .sql.db()
      .delete(juniorConversationEvents)
      .where(eq(juniorConversationEvents.conversationId, source));
    await expect(
      openConversationProjection(testApp(), { conversationId: forkId }),
    ).rejects.toBeInstanceOf(HistoryBaseMissingError);
  });

  it("keeps private forks private and rejects inaccessible or unfinished cutoffs without creating roots", async () => {
    const store = testApp().stores.conversations;
    const events = testApp().stores.events;
    const source = "local:web:private-source";
    await store.recordActivity({
      conversationId: source,
      destination: { platform: "local", conversationId: source },
      actor: { email: "owner@example.com" },
      source: "web",
      visibility: "private",
    });
    const message = assistantMessage("Private answer.");
    await events.append(source, [
      {
        createdAtMs: Date.now(),
        idempotencyKey: "message:reply:agent",
        data: historyItemFromPiMessage(message, contextProvenance),
      },
      {
        createdAtMs: Date.now(),
        data: {
          type: "message",
          messageId: "reply",
          role: "assistant",
          text: "Private answer.",
        },
      },
    ]);
    const owner = await authenticatedApi(OWNER_EMAIL);
    const stranger = await authenticatedApi("stranger@example.com");
    const url = `/api/conversations/${source}/forks`;
    expect((await stranger.request(url, forkRequest("reply"))).status).toBe(
      403,
    );
    // People cannot fork a Conversation without a Quick question.
    expect(
      (
        await owner.request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messageId: "reply", idempotencyKey: "plain" }),
        })
      ).status,
    ).toBe(400);
    expect((await owner.request(url, forkRequest("missing"))).status).toBe(409);
    expect(
      (
        await createJuniorApi({ app: testApp() }).request(
          url,
          forkRequest("reply"),
        )
      ).status,
    ).toBe(401);
    expect(
      await testApp()
        .sql.db()
        .select()
        .from(juniorConversations)
        .where(eq(juniorConversations.forkedFromConversationId, source)),
    ).toEqual([]);
    const result = forkConversationResponseSchema.parse(
      await (await owner.request(url, forkRequest("reply"))).json(),
    );
    expect(
      await store.get({ conversationId: result.conversationId }),
    ).toMatchObject({ visibility: "private" });
    const hidden = conversationDetailReportSchema.parse(
      await (
        await stranger.request(`/api/conversations/${result.conversationId}`)
      ).json(),
    );
    expect(hidden.eventHistory.status).toBe("redacted");
    expect(hidden.forkedFromConversationId).toBeUndefined();
    expect(hidden.canFork).toBe(false);
    const child = "local:web:private-child";
    await store.createChild({
      kind: "task",
      childConversationId: child,
      parentConversationId: source,
    });
    const readDetail = async (id: string) =>
      conversationDetailReportSchema.parse(
        await (await owner.request(`/api/conversations/${id}`)).json(),
      );
    expect((await readDetail(source)).canFork).toBe(true);
    expect((await readDetail(child)).canFork).toBe(false);
    const toolCall = assistantMessage(
      [
        {
          type: "toolCall",
          id: "pending",
          name: "bash",
          arguments: { command: "echo hello" },
        },
      ],
      "toolUse",
    );
    await events.append(source, [
      {
        createdAtMs: Date.now(),
        data: historyItemFromPiMessage(toolCall, contextProvenance),
      },
      {
        createdAtMs: Date.now(),
        idempotencyKey: "message:unfinished:agent",
        data: historyItemFromPiMessage(message, contextProvenance),
      },
    ]);
    expect(
      (await owner.request(url, forkRequest("unfinished", "bad-boundary")))
        .status,
    ).toBe(409);
  });

  it("starts a hidden read-only Quick question", async () => {
    const source = "local:web:quick-question-source";
    const reply = await storeAnsweredTurn(source, {
      question: "Which option?",
      answer: "Use the blue option.",
      turn: "first",
      visibility: "public",
    });
    // A reader of a public Conversation asks in a fork of their own.
    const reader = await authenticatedApi("reader@example.com");
    // The feed change token covers the same rows as the feed.
    const feedToken = async () =>
      versionsSchema.parse(await (await reader.request("/api/versions")).json())
        .conversations;
    const emptyFeedToken = await feedToken();
    const quote = "blue <option>";
    const response = await reader.request(
      `/api/conversations/${encodeURIComponent(source)}/forks`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messageId: reply,
          idempotencyKey: "quick-1",
          quickQuestion: { quote },
        }),
      },
    );
    expect(response.status).toBe(200);
    const { conversationId } = forkConversationResponseSchema.parse(
      await response.json(),
    );
    expect(
      await testApp().stores.conversations.get({ conversationId }),
    ).toMatchObject({
      kind: "quick_question",
      visibility: "private",
    });

    // The model reads the source history and then one note. The Turn itself
    // keeps the normal system prompt, tools, and model.
    const notes = JSON.stringify(
      (await testApp().stores.events.loadHistory(conversationId)).find(
        (event) => event.idempotencyKey === "fork:note",
      ),
    );
    expect(notes).toContain("blue &lt;option&gt;");
    expect(notes).toContain("read-only");

    const listed = async (api: Hono<JuniorApiEnv>) => {
      const feed = (await (await api.request("/api/conversations")).json()) as {
        conversations: Array<{ conversationId: string }>;
      };
      return feed.conversations.map((item) => item.conversationId);
    };
    const sourceForks = async () =>
      conversationDetailReportSchema.parse(
        await (
          await reader.request(
            `/api/conversations/${encodeURIComponent(source)}`,
          )
        ).json(),
      ).forks;
    expect(await listed(reader)).not.toContain(conversationId);
    expect(await feedToken()).toBe(emptyFeedToken);
    expect(await sourceForks()).toEqual([]);
  });
});
