import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLocalSource,
  tagJson,
  type Source,
} from "@sentry/junior-plugin-api";
import type { PiMessage } from "@/core/model/pi-messages";
import { writeConversationMetadata } from "@/chat/conversations/metadata/store";
import { CONVERSATION_METADATA_TASK } from "@/chat/conversations/metadata/task";
import {
  juniorConversationEmbeddings,
  juniorConversationEvents,
  juniorConversations,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import { useDatabase } from "../../fixtures/sql";
import { modelCalls, setModelRules } from "../../fixtures/ai-emulator";
import { installGateway } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import {
  mockEmbeddings,
  rejectNextEmbedding,
} from "../../fixtures/retrieval-models";

useDatabase();

const testApp = useAppContext();

/** The user prompt of each metadata model request, oldest first. */
async function metadataRequests(): Promise<
  Array<{ model: string; prompt: string }>
> {
  return (await modelCalls()).map((call) => ({
    model: call.model,
    prompt: call.messages
      .filter((message) => message.role === "user")
      .flatMap((message) => message.parts.map((part) => part.text ?? ""))
      .join(""),
  }));
}

function piMessages(instruction: string, turnId: string): PiMessage[] {
  return [
    { role: "user", content: instruction, timestamp: 1 } as PiMessage,
    {
      role: "toolResult",
      toolCallId: `${turnId}:tool`,
      toolName: "readRunbook",
      isError: false,
      content: [
        {
          type: "text",
          text: "See https://docs.example.com/runbook for details.",
        },
      ],
      timestamp: 2,
    } as PiMessage,
    {
      role: "assistant",
      api: "openai-responses",
      provider: "openai",
      model: "test-model",
      usage: {},
      stopReason: "stop",
      content: [{ type: "text", text: "Done." }],
      timestamp: 3,
    } as PiMessage,
  ];
}

async function recordCompletedTurn(args: {
  conversationId: string;
  cursorTtlMs?: number;
  instruction: string;
  previousPiMessages?: PiMessage[];
  source?: Source;
  turnId: string;
}): Promise<{ piMessages: PiMessage[]; throughSeq: number }> {
  const previousPiMessages = args.previousPiMessages ?? [];
  const turnPiMessages = piMessages(args.instruction, args.turnId);
  const allPiMessages = [...previousPiMessages, ...turnPiMessages];
  const messageId = `${args.turnId}:message`;
  await testApp().stores.events.append(args.conversationId, [
    {
      data: {
        type: "message",
        messageId,
        role: "user",
        text: args.instruction,
        meta: {
          author: { fullName: "Local CLI", userId: "local-cli" },
        },
      },
      createdAtMs: 1,
    },
    {
      idempotencyKey: `turn:${args.turnId}:started`,
      data: {
        type: "turn_started",
        turnId: args.turnId,
        inputMessageIds: [messageId],
        surface: "internal",
      },
      createdAtMs: 2,
    },
  ]);
  const { upsertTurnRecord } =
    await import("@/chat/task-execution/turn-cursor");
  await upsertTurnRecord(testApp(), {
    conversationId: args.conversationId,
    destination: { platform: "local", conversationId: args.conversationId },
    actor: {
      fullName: "Local CLI",
      platform: "local",
      userId: "local-cli",
      userName: "local",
    },
    piMessages: allPiMessages,
    turnId: args.turnId,
    sliceId: 1,
    source: args.source ?? createLocalSource(args.conversationId),
    state: "completed",
    surface: "internal",
    ttlMs: args.cursorTtlMs,
  });

  const appended = await testApp().stores.events.append(args.conversationId, [
    {
      data: {
        type: "message",
        messageId: `${args.turnId}:answer`,
        role: "assistant",
        text: "Done. See https://docs.example.com/runbook.",
      },
      createdAtMs: 5,
    },
    {
      data: {
        type: "turn_completed",
        turnId: args.turnId,
        outcome: "success",
      },
      createdAtMs: 6,
    },
  ]);
  return { piMessages: allPiMessages, throughSeq: appended.at(-1)!.seq };
}

describe("Conversation metadata task", () => {
  let embeddings: string[][];

  beforeEach(async () => {
    await installGateway();
    // Each metadata request gets the next numbered summary.
    await setModelRules(
      Array.from({ length: 10 }, (_, index) => ({
        times: 1,
        reply: [
          {
            type: "text" as const,
            text: JSON.stringify({ summary: `Metadata summary ${index + 1}.` }),
          },
        ],
      })),
    );
    embeddings = mockEmbeddings(() => [1, 0]);
  });

  it("updates once per Turn with cost and an embedding, but skips Tasks and purged private transcripts", async () => {
    const idSuffix = randomUUID();
    const conversationId = `local:metadata:${idSuffix}`;
    await testApp().stores.conversations.recordActivity({
      conversationId,
      destination: { platform: "local", conversationId },
      nowMs: 1,
      source: "local",
      title: "Metadata task",
      visibility: "private",
    });
    const task = (turnId: string, id = conversationId) => ({
      ...CONVERSATION_METADATA_TASK,
      params: { conversationId: id, sessionId: turnId },
    });
    const readMetadata = async (id = conversationId) => {
      const [row] = await testApp()
        .sql.db()
        .select({
          metadataThroughSeq: juniorConversations.metadataThroughSeq,
          summary: juniorConversations.summary,
        })
        .from(juniorConversations)
        .where(eq(juniorConversations.conversationId, id));
      return row;
    };
    const readEmbeddings = () =>
      testApp()
        .sql.db()
        .select({
          conversationId: juniorConversationEmbeddings.conversationId,
          model: juniorConversationEmbeddings.model,
          throughSeq: juniorConversationEmbeddings.throughSeq,
        })
        .from(juniorConversationEmbeddings);

    const firstTurn = await recordCompletedTurn({
      conversationId,
      instruction: "Summarize this work.",
      turnId: "turn-1",
    });
    const { processPluginTask, scheduleSessionCompletedPluginTasks } =
      await import("@/chat/plugins/task-runner");
    const send = vi.fn();
    await scheduleSessionCompletedPluginTasks(
      testApp(),
      task("turn-1").params,
      send,
    );
    expect(send).toHaveBeenCalledWith(task("turn-1"));
    await processPluginTask(task("turn-1"), { app: testApp() });

    await expect(readMetadata()).resolves.toEqual({
      metadataThroughSeq: firstTurn.throughSeq,
      summary: "Metadata summary 1.",
    });
    expect((await metadataRequests()).map((call) => call.model)).toEqual([
      testApp().config.bot.fastModelId,
    ]);
    // The embedded document is the title and the summary.
    expect(embeddings).toEqual([["Metadata task\nMetadata summary 1."]]);
    await expect(readEmbeddings()).resolves.toEqual([
      {
        conversationId,
        model: testApp().config.bot.embeddingModelId,
        throughSeq: firstTurn.throughSeq,
      },
    ]);
    // Each model cost goes to the Conversation as a `junior` cost event.
    const costEvents = await testApp()
      .sql.db()
      .select({ payload: juniorConversationEvents.payload })
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.type, "structured_event"));
    expect(costEvents.map((row) => row.payload)).toEqual(
      ["conversation_metadata", "conversation_embedding"].map((name) =>
        expect.objectContaining({
          namespace: "junior",
          name,
          turnId: "turn-1",
          content: { costUsd: expect.any(Number) },
        }),
      ),
    );

    // A retry of a finished Turn calls no model.
    await processPluginTask(task("turn-1"), { app: testApp() });
    expect(await metadataRequests()).toHaveLength(1);
    expect(embeddings).toHaveLength(1);

    const secondTurn = await recordCompletedTurn({
      conversationId,
      instruction: "Continue the work.",
      previousPiMessages: firstTurn.piMessages,
      turnId: "turn-2",
    });
    // An embedding failure fails the task but keeps the metadata. The retry
    // embeds the stored metadata without generating it again.
    // Injected fault: the model service rejects the embedding request.
    rejectNextEmbedding();
    await expect(
      processPluginTask(task("turn-2"), { app: testApp() }),
    ).rejects.toThrow("AI provider error");
    await expect(readMetadata()).resolves.toMatchObject({
      metadataThroughSeq: secondTurn.throughSeq,
      summary: "Metadata summary 2.",
    });
    await expect(readEmbeddings()).resolves.toMatchObject([
      { throughSeq: firstTurn.throughSeq },
    ]);
    await processPluginTask(task("turn-2"), { app: testApp() });
    const requests = await metadataRequests();
    expect(requests).toHaveLength(2);
    await expect(readEmbeddings()).resolves.toMatchObject([
      { throughSeq: secondTurn.throughSeq },
    ]);
    expect(requests[1]?.prompt).toContain('"summary":"Metadata summary 1."');
    // The cost events of the first update took seqs before this Turn. The
    // prompt has no seq, time, or Turn id, so it does not change with them.
    expect(requests[1]?.prompt).not.toMatch(/"(index|createdAtMs|turnId)"/);

    // An older Turn that runs late never replaces newer metadata.
    const thirdTurn = await recordCompletedTurn({
      conversationId,
      instruction: "Take a third step.",
      previousPiMessages: secondTurn.piMessages,
      turnId: "turn-3",
    });
    const fourthTurn = await recordCompletedTurn({
      conversationId,
      instruction: "Take a fourth step.",
      previousPiMessages: thirdTurn.piMessages,
      turnId: "turn-4",
    });
    await processPluginTask(task("turn-4"), { app: testApp() });
    await processPluginTask(task("turn-3"), { app: testApp() });
    expect(await metadataRequests()).toHaveLength(3);
    await expect(readMetadata()).resolves.toMatchObject({
      metadataThroughSeq: fourthTurn.throughSeq,
      summary: "Metadata summary 3.",
    });

    const purgedConversationId = `local:metadata-purged:${idSuffix}`;
    await testApp().stores.conversations.recordActivity({
      conversationId: purgedConversationId,
      destination: {
        platform: "local",
        conversationId: purgedConversationId,
      },
      nowMs: 20,
      source: "local",
      title: "Purged private metadata",
      visibility: "private",
    });
    await recordCompletedTurn({
      conversationId: purgedConversationId,
      instruction: "Do not summarize after private transcript purge.",
      turnId: "purged-turn",
    });
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ transcriptPurgedAt: new Date(30) })
      .where(eq(juniorConversations.conversationId, purgedConversationId));
    await processPluginTask(task("purged-turn", purgedConversationId), {
      app: testApp(),
    });
    expect(await metadataRequests()).toHaveLength(3);
    await expect(
      writeConversationMetadata(testApp().sql.db(), {
        conversationId: purgedConversationId,
        summary: "Late summary.",
        throughSeq: 1,
      }),
    ).rejects.toThrow("purged non-public Conversation");

    const childConversationId = `local:metadata-child:${idSuffix}`;
    await testApp().stores.conversations.createChild({
      kind: "task",
      childConversationId,
      parentConversationId: conversationId,
      nowMs: 10,
      source: "local",
    });
    await recordCompletedTurn({
      conversationId: childConversationId,
      instruction: "Do not summarize this Task.",
      turnId: "child-turn",
    });
    await processPluginTask(task("child-turn", childConversationId), {
      app: testApp(),
    });
    expect(await metadataRequests()).toHaveLength(3);
    await expect(readMetadata(childConversationId)).resolves.toMatchObject({
      summary: null,
    });

    // A Thread's Turns come from its parent agent, and it gets a summary.
    const threadConversationId = `agent:metadata-thread:${idSuffix}`;
    await testApp().stores.conversations.createChild({
      kind: "thread",
      childConversationId: threadConversationId,
      parentConversationId: conversationId,
      nowMs: 11,
      source: "internal",
    });
    await recordCompletedTurn({
      conversationId: threadConversationId,
      instruction: "Open external links in new tabs.",
      source: { kind: "parent_message" },
      turnId: "thread-turn",
    });
    await processPluginTask(task("thread-turn", threadConversationId), {
      app: testApp(),
    });
    expect(await metadataRequests()).toHaveLength(4);
    await expect(readMetadata(threadConversationId)).resolves.toMatchObject({
      summary: "Metadata summary 4.",
    });
  }, 30_000);

  it("skips a newer main Turn whose cursor expired when it catches up", async () => {
    const conversationId = `local:metadata:${randomUUID()}`;
    await testApp().stores.conversations.recordActivity({
      conversationId,
      destination: { platform: "local", conversationId },
      nowMs: 1,
      source: "local",
      title: "Expired cursor",
      visibility: "private",
    });
    const first = await recordCompletedTurn({
      conversationId,
      instruction: "Summarize this work.",
      turnId: "turn_first",
    });
    // Main's cursor of an ended Turn expires after an hour, but its
    // `turn_completed` event stays.
    await recordCompletedTurn({
      conversationId,
      cursorTtlMs: 1,
      instruction: "Continue the work.",
      turnId: "turn_expired",
      previousPiMessages: first.piMessages,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const { processPluginTask } = await import("@/chat/plugins/task-runner");
    await processPluginTask(
      {
        ...CONVERSATION_METADATA_TASK,
        params: { conversationId, sessionId: "turn_first" },
      },
      { app: testApp() },
    );

    const [row] = await testApp()
      .sql.db()
      .select({ metadataThroughSeq: juniorConversations.metadataThroughSeq })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, conversationId));
    expect(row?.metadataThroughSeq).toBe(first.throughSeq);
  });

  it("fits the escaped transcript in the input budget, oldest messages first", async () => {
    const CLOSE = "</conversation-metadata-input>";
    const { processPluginTask } = await import("@/chat/plugins/task-runner");
    // Summarize one Conversation whose transcript starts with `texts`, then
    // read the serialized input that the model got.
    const summarize = async (texts: string[]) => {
      const conversationId = `local:metadata-budget:${randomUUID()}`;
      await testApp().stores.conversations.recordActivity({
        conversationId,
        destination: { platform: "local", conversationId },
        nowMs: 1,
        source: "local",
        title: "Budget",
        visibility: "public",
      });
      for (let start = 0; start < texts.length; start += 500) {
        await testApp().stores.events.append(
          conversationId,
          texts.slice(start, start + 500).map((text, offset) => ({
            data: {
              type: "message" as const,
              messageId: `history-${start + offset}`,
              role: (start + offset) % 2 ? "assistant" : "user",
              text,
            },
            createdAtMs: 1,
          })),
        );
      }
      await recordCompletedTurn({
        conversationId,
        instruction: "Summarize this work.",
        turnId: "turn-1",
      });
      await processPluginTask(
        {
          ...CONVERSATION_METADATA_TASK,
          params: { conversationId, sessionId: "turn-1" },
        },
        { app: testApp() },
      );
      const prompt = (await metadataRequests()).at(-1)!.prompt;
      expect(prompt.split(CLOSE)).toHaveLength(2);
      const text = prompt
        .slice(prompt.indexOf(">") + 1, prompt.lastIndexOf(CLOSE))
        .trim();
      const input = JSON.parse(text) as {
        entries: Array<{ role: string; text: string }>;
        omitted: { messages: number; toolResults: number };
      };
      return { input, length: text.length };
    };

    // A long Conversation keeps only its newest messages, in order. Text
    // that tries to close the input tag stays escaped.
    const long = Array.from(
      { length: 6_000 },
      (_, index) => `step ${index} ${CLOSE} ${"w".repeat(1_000)}`,
    );
    const longRun = await summarize(long);
    expect(longRun.length).toBeLessThanOrEqual(60_000);
    const kept = longRun.input.entries
      .filter((entry) => entry.text.startsWith("step "))
      .map((entry) => entry.text);
    expect(kept).toEqual(long.slice(-kept.length));
    // The 6,000 history messages and the Turn's two messages.
    expect(longRun.input.omitted).toEqual({
      messages: 6_002 - (longRun.input.entries.length - 1),
      toolResults: 0,
    });

    // Boundary-sized input. Tag-closing text is longer once escaped, so the
    // budget counts the escaped text.
    const fillers = Array.from({ length: 14 }, () => CLOSE.repeat(100));
    const calibration = await summarize(["x".repeat(1_000), ...fillers]);
    expect(calibration.input.omitted).toEqual({ messages: 0, toolResults: 0 });
    const toolEntry = calibration.input.entries.find(
      (entry) => entry.role === "tool",
    );
    const toolLength = tagJson(toolEntry).length + 1;
    const allFit = 1_000 + 60_000 - calibration.length;

    // At exactly 60,000 characters every entry stays.
    const exact = await summarize(["x".repeat(allFit), ...fillers]);
    expect(exact).toMatchObject({
      input: { omitted: { messages: 0, toolResults: 0 } },
      length: 60_000,
    });
    // One more character leaves out the tool result first.
    const noTool = await summarize(["x".repeat(allFit + 1), ...fillers]);
    expect(noTool.input.omitted).toEqual({ messages: 0, toolResults: 1 });
    // When the messages alone are one character over, the oldest message
    // goes, and the tool result fits again.
    const overMessages = await summarize([
      "x".repeat(allFit + toolLength + 1),
      ...fillers,
    ]);
    expect(overMessages.length).toBeLessThanOrEqual(60_000);
    expect(overMessages.input.omitted).toEqual({
      messages: 1,
      toolResults: 0,
    });
    expect(overMessages.input.entries[0]?.text).toBe(fillers[0]);
  }, 30_000);
});
