import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import {
  backfillCacheWarmingGaps,
  scanIdlePeriods,
} from "@/chat/cache-warming/backfill";
import { NO_REPLY_GAP_MS } from "@/chat/cache-warming/model";
import { GLOBAL_GAPS_TTL_MS } from "@/chat/cache-warming/warmup";
import {
  contextProvenance,
  instructionProvenanceFor,
} from "@/chat/conversations/provenance";
import { resolveViewerUser, setUserAdminFromSql } from "@/chat/plugins/viewer";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { historyItemFromPiMessage } from "@/core/history/items";
import { getStateAdapter } from "@/chat/state/adapter";
import { createAgent } from "../fixtures/agent";
import { closeConversationFixture } from "../fixtures/conversation";
import {
  createConversationWorkQueueTestAdapter,
  runTestHeartbeat,
} from "../fixtures/conversation-work";
import { mockTitleModel } from "../fixtures/title-model";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

const MINUTE = 60_000;
const BACKFILL_KEY = "junior:cache_warming:backfill:work_state:v2";
// Older releases wrote `done` here with no TTL.
const LEGACY_BACKFILL_KEY = "junior:cache_warming:backfill:work_state";
const T0 = Date.parse("2026-06-01T09:00:00.000Z");
const SEGMENTS = [
  "user:1:none",
  "user:2-3:none",
  "user:4+:none",
  "system:1:none",
  "system:2-3:none",
  "system:4+:none",
];

function reply(
  prefixTokens: number,
  startedAtMs = Date.now(),
): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
    api: "test",
    provider: "test",
    model: "test",
    usage: {
      input: 10,
      output: 10,
      cacheRead: prefixTokens,
      cacheWrite: 0,
      totalTokens: prefixTokens + 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    // Pi sets this when the request starts.
    timestamp: startedAtMs,
  };
}

// Run one Turn per entry through the real Conversation path. Each Turn makes
// one model request at its own time, with its own cached prefix size.
async function runTurns(turns: Array<{ atMs: number; prefixTokens: number }>) {
  let request = 0;
  // The faux provider estimates its own usage, so this stream sets it.
  const modelStream: AgentRequestStreamFn = () => {
    const stream = createAssistantMessageEventStream();
    const message = reply(turns[request++]!.prefixTokens);
    queueMicrotask(() => {
      stream.push({ type: "done", reason: "stop", message });
      stream.end(message);
    });
    return stream;
  };
  // This OpenAI model is never warmed, so live recording writes no gaps
  // while these Turns run.
  const agent = await createAgent({
    modelStream,
    botConfig: { modelId: "openai/gpt-5.5" },
  });
  for (const [index, turn] of turns.entries()) {
    vi.setSystemTime(turn.atMs);
    await agent.run(`Question ${index + 1}`);
  }
  return agent.conversationId();
}

const gaps = (segment: string) =>
  getStateAdapter().getList<number>(`junior:cache_warming:gaps:${segment}`);

async function heartbeat(nowMs: number) {
  vi.setSystemTime(nowMs);
  await runTestHeartbeat(createConversationWorkQueueTestAdapter(), nowMs);
}

describe("cache warming gap backfill", () => {
  afterEach(async () => {
    vi.useRealTimers();
    const state = getStateAdapter();
    await state.delete(LEGACY_BACKFILL_KEY);
    await state.delete(BACKFILL_KEY);
    for (const segment of SEGMENTS) {
      await state.delete(`junior:cache_warming:gaps:${segment}`);
    }
    await closeConversationFixture();
  });

  it("fills each empty gap list from the stored Turns", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    mockTitleModel("Conversation title");
    // An older release completed a run and kept `done` with no TTL. The
    // backfill runs again under its new key.
    await getStateAdapter().set(LEGACY_BACKFILL_KEY, "done");
    // Live recording already has a gap for later Turns of people. The
    // backfill does not add to it.
    await getStateAdapter().appendToList(
      "junior:cache_warming:gaps:user:4+:none",
      1,
    );

    // A person replies 7 minutes after the first Turn and 60 minutes after
    // the second. The third Turn has a prefix too small to warm, so its
    // 2 minute gap is not a gap that live recording would record.
    const conversationId = await runTurns([
      { atMs: T0, prefixTokens: 60_000 },
      { atMs: T0 + 7 * MINUTE, prefixTokens: 60_000 },
      { atMs: T0 + 67 * MINUTE, prefixTokens: 1_000 },
      { atMs: T0 + 69 * MINUTE, prefixTokens: 60_000 },
    ]);

    // The parent agent sends this Turn to its child Thread with the

    // person's Actor. No person sent it, so it is a system Turn.
    const threadId = `${conversationId}:thread`;
    await getAppContext().stores.conversations.createChild({
      childConversationId: threadId,
      kind: "thread",
      parentConversationId: conversationId,
      nowMs: T0,
    });
    await getAppContext().stores.events.append(threadId, [
      {
        createdAtMs: T0 + MINUTE,
        data: {
          type: "message",
          messageId: "parent-task-1",
          role: "user",
          text: "Check the logs.",
        },
      },
      {
        createdAtMs: T0 + MINUTE,
        data: {
          type: "turn_started",
          turnId: "turn-parent-task-1",
          inputMessageIds: ["parent-task-1"],
          surface: "api",
        },
      },
      {
        createdAtMs: T0 + MINUTE,
        data: historyItemFromPiMessage(
          { role: "user", content: "Check the logs.", timestamp: T0 + MINUTE },
          instructionProvenanceFor({ platform: "web", userId: "user-1" }),
        ),
      },
      {
        createdAtMs: T0 + 2 * MINUTE,
        data: historyItemFromPiMessage(
          reply(60_000, T0 + MINUTE),
          contextProvenance,
        ),
      },
    ]);
    await heartbeat(T0 + 130 * MINUTE);

    expect(await gaps("user:1:none")).toEqual([7 * MINUTE]);
    expect(await gaps("user:2-3:none")).toEqual([NO_REPLY_GAP_MS]);
    expect(await gaps("user:4+:none")).toEqual([1]);
    expect(await gaps("system:1:none")).toEqual([NO_REPLY_GAP_MS]);

    await getStateAdapter().delete("junior:cache_warming:gaps:user:1:none");
    await heartbeat(T0 + 131 * MINUTE);
    expect(await gaps("user:1:none")).toEqual([]);

    // The completed run expires after the gap list TTL, so a later heartbeat
    // checks for empty lists again.
    vi.setSystemTime(T0 + 130 * MINUTE + GLOBAL_GAPS_TTL_MS - MINUTE);
    expect(await getStateAdapter().get(BACKFILL_KEY)).toBe("done");
    vi.setSystemTime(T0 + 130 * MINUTE + GLOBAL_GAPS_TTL_MS);
    expect(await getStateAdapter().get(BACKFILL_KEY)).toBeNull();
  });

  it("keeps the Actor that started a Turn when a person steers it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const conversationId = "local:test:backfill-steer";
    await getAppContext().stores.conversations.recordActivity({
      conversationId,
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      activityAtMs: T0,
      nowMs: T0,
    });
    const person = instructionProvenanceFor({
      platform: "slack",
      teamId: "T123",
      userId: "U123",
    });
    await getAppContext().stores.events.append(conversationId, [
      {
        createdAtMs: T0,
        data: historyItemFromPiMessage(
          { role: "user", content: "Run the check.", timestamp: T0 },
          instructionProvenanceFor({ platform: "system", name: "scheduler" }),
        ),
      },
      {
        createdAtMs: T0 + MINUTE / 2,
        data: historyItemFromPiMessage(
          { ...reply(60_000, T0), stopReason: "toolUse" },
          contextProvenance,
        ),
      },
      {
        createdAtMs: T0 + MINUTE / 2,
        data: historyItemFromPiMessage(
          { role: "user", content: "Also check staging.", timestamp: T0 },
          person,
        ),
      },
      {
        createdAtMs: T0 + 2 * MINUTE,
        data: historyItemFromPiMessage(
          reply(60_000, T0 + MINUTE),
          contextProvenance,
        ),
      },
    ]);

    vi.setSystemTime(T0 + 130 * MINUTE);
    await backfillCacheWarmingGaps(getAppContext(), {
      nowMs: T0 + 130 * MINUTE,
    });
    expect(await gaps("system:1:none")).toEqual([NO_REPLY_GAP_MS]);
    expect(await gaps("user:1:none")).toEqual([]);
  });

  it("completes with the gaps it has when its scan budget is used", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    mockTitleModel("Conversation title");
    const conversationId = await runTurns([
      { atMs: T0 + 30 * MINUTE, prefixTokens: 60_000 },
      { atMs: T0 + 37 * MINUTE, prefixTokens: 60_000 },
    ]);
    // A Task that ended long ago. Newest first, it is in the second batch.
    const taskId = `${conversationId}:task`;
    await getAppContext().stores.conversations.createChild({
      childConversationId: taskId,
      kind: "task",
      parentConversationId: conversationId,
      nowMs: T0,
    });
    await getAppContext().stores.events.append(taskId, [
      {
        createdAtMs: T0 + MINUTE,
        data: historyItemFromPiMessage(
          reply(60_000, T0 + MINUTE),
          contextProvenance,
        ),
      },
    ]);
    // With the person Conversation, these fill the first batch and more.
    for (let i = 0; i < 10; i++) {
      await getAppContext().stores.conversations.recordActivity({
        conversationId: `local:test:backfill-budget:${i}`,
        destination: { platform: "slack", teamId: "T123", channelId: "C123" },
        activityAtMs: T0 + 20 * MINUTE,
        nowMs: T0 + 20 * MINUTE,
      });
    }

    vi.setSystemTime(T0 + 130 * MINUTE);
    await backfillCacheWarmingGaps(getAppContext(), {
      nowMs: T0 + 130 * MINUTE,
      budgetMs: 0,
    });
    expect(await gaps("user:1:none")).toEqual([7 * MINUTE]);
    expect(await gaps("system:1:none")).toEqual([]);

    // The run completed, so a heartbeat does not scan the rest.
    await heartbeat(T0 + 131 * MINUTE);
    expect(await gaps("system:1:none")).toEqual([]);
  });
});

describe("cache warming history replay", () => {
  afterEach(async () => {
    vi.useRealTimers();
    const state = getStateAdapter();
    await state.delete(BACKFILL_KEY);
    for (const segment of SEGMENTS) {
      await state.delete(`junior:cache_warming:gaps:${segment}`);
    }
    await closeConversationFixture();
  });

  const MODEL_ID = "anthropic/claude-opus-5.5";
  const DAY_1 = Date.parse("2031-07-01T09:00:00.000Z");
  const DAY_2 = Date.parse("2031-07-02T09:00:00.000Z");

  // Store the model calls of one Conversation, each at its own time and with
  // its own cache usage.
  async function storeCalls(
    conversationId: string,
    calls: Array<{
      atMs: number;
      cacheRead: number;
      cacheWrite?: number;
      stopReason?: "stop" | "toolUse";
      text?: string;
      toolName?: string;
      /** The stored result of the tool call. */
      toolFailed?: boolean;
    }>,
    kind?: "automation",
  ) {
    await getAppContext().stores.conversations.recordActivity({
      conversationId,
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      activityAtMs: calls.at(-1)!.atMs,
      nowMs: calls[0]!.atMs,
      kind,
    });
    await getAppContext().stores.events.append(
      conversationId,
      calls.flatMap((call) => {
        const message = reply(call.cacheRead, call.atMs);
        const result = call.toolName
          ? [
              {
                createdAtMs: call.atMs + 2_000,
                data: historyItemFromPiMessage(
                  {
                    role: "toolResult" as const,
                    toolCallId: `call-${call.atMs}`,
                    toolName: call.toolName,
                    content: [{ type: "text" as const, text: "{}" }],
                    isError: call.toolFailed ?? false,
                    timestamp: call.atMs + 2_000,
                  },
                  contextProvenance,
                ),
              },
            ]
          : [];
        const assistant = {
          createdAtMs: call.atMs + 1_000,
          data: historyItemFromPiMessage(
            {
              ...message,
              ...(call.toolName
                ? {
                    content: [
                      {
                        type: "toolCall" as const,
                        id: `call-${call.atMs}`,
                        name: call.toolName,
                        arguments: {},
                      },
                    ],
                  }
                : call.text
                  ? { content: [{ type: "text" as const, text: call.text }] }
                  : undefined),
              model: MODEL_ID,
              stopReason: call.stopReason ?? "stop",
              usage: { ...message.usage, cacheWrite: call.cacheWrite ?? 0 },
            },
            contextProvenance,
          ),
        };
        return [assistant, ...result];
      }),
    );
  }

  it("replays answer tool endings and Automation idle periods like live recording", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // An answer tool call ends the Turn, so the next call ends an idle period.
    await storeCalls("local:test:replay-answer-tool", [
      {
        atMs: DAY_1,
        cacheRead: 60_000,
        stopReason: "toolUse",
        toolName: "reply",
      },
      { atMs: DAY_1 + 7 * MINUTE, cacheRead: 60_000 },
    ]);
    // A failed answer tool call does not end the Turn: the retry ends a tool
    // wait.
    const RETRY = DAY_1 + 30 * MINUTE;
    await storeCalls("local:test:replay-failed-answer-tool", [
      {
        atMs: RETRY,
        cacheRead: 60_000,
        stopReason: "toolUse",
        toolName: "reply",
        toolFailed: true,
      },
      {
        atMs: RETRY + MINUTE,
        cacheRead: 60_000,
        stopReason: "toolUse",
        toolName: "reply",
      },
    ]);
    // An Automation run that waits on its running child agent.
    const RUN = DAY_1 + 60 * MINUTE;
    await storeCalls(
      "local:test:replay-automation-child",
      [{ atMs: RUN, cacheRead: 60_000 }],
      "automation",
    );
    await getAppContext().stores.conversations.recordActivity({
      conversationId: "local:test:replay-automation-child:task",
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      activityAtMs: RUN,
      nowMs: RUN,
    });
    // The parent's marker says its child agent still runs.
    await getAppContext().stores.events.append(
      "local:test:replay-automation-child",
      [
        {
          createdAtMs: RUN - MINUTE,
          data: {
            type: "subagent_started",
            subagentInvocationId: "replay-automation-child",
            subagentKind: "agent",
            childConversationId: "local:test:replay-automation-child:task",
            parentToolCallId: "spawn-child",
            task: "Check the deploy.",
          },
        },
      ],
    );
    // An Automation run with no child that never gets a later Turn.
    await storeCalls(
      "local:test:replay-automation-alone",
      [{ atMs: RUN + 60 * MINUTE, cacheRead: 60_000 }],
      "automation",
    );
    // A person's reply in an Automation Conversation needs no pending work.
    const REPLY = RUN + 120 * MINUTE;
    const replyId = "local:test:replay-automation-reply";
    await getAppContext().stores.conversations.recordActivity({
      conversationId: replyId,
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      activityAtMs: REPLY,
      nowMs: REPLY,
      kind: "automation",
    });
    await getAppContext().stores.events.append(replyId, [
      {
        createdAtMs: REPLY,
        data: {
          type: "message",
          messageId: "reply-1",
          role: "user",
          text: "Run it again.",
          meta: { source: "slack" },
        },
      },
      {
        createdAtMs: REPLY,
        data: {
          type: "turn_started",
          turnId: "turn-reply-1",
          inputMessageIds: ["reply-1"],
          surface: "slack",
        },
      },
      {
        createdAtMs: REPLY,
        data: historyItemFromPiMessage(
          { role: "user", content: "Run it again.", timestamp: REPLY },
          instructionProvenanceFor({
            platform: "slack",
            teamId: "T123",
            userId: "U123",
          }),
        ),
      },
      {
        createdAtMs: REPLY + 1_000,
        data: historyItemFromPiMessage(
          { ...reply(60_000, REPLY), model: MODEL_ID },
          contextProvenance,
        ),
      },
    ]);

    const nowMs = DAY_2 + 26 * 60 * MINUTE;
    const { periods, toolWaits } = await scanIdlePeriods(getAppContext(), {
      windowStartMs: DAY_1 - MINUTE,
      nowMs,
      budgetMs: 60_000,
    });
    expect(toolWaits).toEqual([
      expect.objectContaining({ sinceMs: RETRY, gapMs: MINUTE }),
    ]);
    expect(periods).toEqual([
      expect.objectContaining({
        sinceMs: DAY_1,
        turnEnding: "reply",
        gapMs: 7 * MINUTE,
        next: expect.objectContaining({ cacheRead: 60_000 }),
      }),
      expect.objectContaining({ sinceMs: DAY_1 + 7 * MINUTE }),
      expect.objectContaining({ sinceMs: RETRY + MINUTE, turnEnding: "reply" }),
      expect.objectContaining({
        sinceMs: RUN,
        turnEnding: "reply",
        gapMs: nowMs - RUN,
      }),
      expect.objectContaining({ sinceMs: REPLY, turnEnding: "reply" }),
    ]);
  });
});
