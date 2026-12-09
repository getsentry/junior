import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackSource, type Destination } from "@sentry/junior-plugin-api";
import type { JuniorRuntimeServiceOverrides } from "@/chat/app/services";
import { buildDeterministicTurnId } from "@/chat/runtime/turn";
import {
  getTurnRecord,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { resetSlackApiMockState } from "../../msw/handlers/slack-api";
import {
  createTestSlackThread,
  createTestMessage,
} from "../../fixtures/slack-harness";
import { createTestChatRuntime } from "../../fixtures/chat-runtime";
import { resetAssistantTitleProjectionForTests } from "@/chat/slack/assistant-thread/title";
import { neverRunAgentRunner } from "../../fixtures/agent-runner";
import {
  createConversationWorkQueueTestAdapter,
  type ConversationWorkQueueTestAdapter,
} from "../../fixtures/conversation-work";
import { mockTitleModel } from "../../fixtures/title-model";
import { recordTurnStart } from "../../fixtures/turn-start";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const emptyThreadReplies = async () => [];
const ORIGINAL_AI_GATEWAY_API_KEY = process.env["AI_GATEWAY_API_KEY"];

function createRuntime(
  args: {
    queue?: ConversationWorkQueueTestAdapter;
    services?: JuniorRuntimeServiceOverrides;
  } = {},
) {
  const services = args.services ?? {};
  return createTestChatRuntime(testApp(), {
    queue: args.queue,
    services: {
      ...services,
      visionContext: {
        listSlackThreadReplies: emptyThreadReplies,
        ...(services.visionContext ?? {}),
      },
    },
  });
}

function createSlackSourceForTest(channelId: string) {
  return createSlackSource({
    teamId: "T123",
    channelId,
    threadTs: "1700000000.000",

    visibility: "private",
  });
}

function slackDestination(channelId: string) {
  return {
    platform: "slack",
    teamId: "T123",
    channelId,
  } satisfies Destination;
}

function createAwaitingContinuationState(args: {
  activeSessionId: string;
  userMessageId?: string;
}) {
  return {
    conversation: {
      schemaVersion: 1,
      piMessages: [],
      messages: [
        {
          id: args.userMessageId ?? "msg-original",
          role: "user",
          text: "please keep working",
          createdAtMs: 1,
          author: {
            userId: "U-test",
          },
        },
      ],
      processing: {
        activeTurnId: args.activeSessionId,
      },
      vision: {
        byFileId: {},
      },
    },
  };
}

function turnPiMessages(text: string) {
  return [
    {
      role: "user" as const,
      content: [{ type: "text" as const, text }],
      timestamp: 1,
    },
  ];
}

// ── Tests ────────────────────────────────────────────────────────────

describe("bot handlers (integration)", () => {
  beforeEach(async () => {
    process.env["AI_GATEWAY_API_KEY"] = "test-gateway-key";
    mockTitleModel("Test conversation");
    resetAssistantTitleProjectionForTests();
  });

  afterEach(async () => {
    if (ORIGINAL_AI_GATEWAY_API_KEY === undefined) {
      delete process.env["AI_GATEWAY_API_KEY"];
    } else {
      process.env["AI_GATEWAY_API_KEY"] = ORIGINAL_AI_GATEWAY_API_KEY;
    }
    resetSlackApiMockState();
    resetAssistantTitleProjectionForTests();
    vi.restoreAllMocks();
  });

  it("reschedules an awaiting continuation for repeated delivery of the active message", async () => {
    const conversationId = "slack:C9TIMEDUP:1700000000.000";
    const destination = slackDestination("C9TIMEDUP");
    const activeSessionId = "turn_msg-duplicate";
    await recordTurnStart(testApp(), conversationId, activeSessionId);
    await upsertTurnRecord(testApp(), {
      conversationId,
      destination,
      turnId: activeSessionId,
      sliceId: 1,
      state: "paused",
      resumeReason: "yield",
      source: createSlackSourceForTest("C9TIMEDUP"),
      piMessages: turnPiMessages("please keep working"),
    });
    const queue = createConversationWorkQueueTestAdapter();
    const { slackRuntime } = createRuntime({
      queue,
      services: {
        agentRunner: neverRunAgentRunner(),
      },
    });

    const slackThread = await createTestSlackThread(testApp(), {
      id: conversationId,
      state: createAwaitingContinuationState({
        activeSessionId,
        userMessageId: "msg-duplicate",
      }),
    });

    await slackRuntime.handleNewMention(
      slackThread,
      createTestMessage({
        id: "msg-duplicate",
        slackThreadId: conversationId,
        text: "please keep working",
        isMention: true,
      }),
      { conversationId: slackThread.id, destination },
    );

    expect(queue.sentRecords()).toEqual([
      expect.objectContaining({
        conversationId,
        idempotencyKey: expect.stringContaining(
          `agent-continue:${conversationId}:${activeSessionId}:1:`,
        ),
      }),
    ]);
  });

  it("does not start a new turn when rescheduling an active continuation fails", async () => {
    const conversationId = "slack:C9TIMEFAIL:1700000000.000";
    const destination = slackDestination("C9TIMEFAIL");
    const activeSessionId = "turn_msg-original";
    await recordTurnStart(testApp(), conversationId, activeSessionId);
    await upsertTurnRecord(testApp(), {
      conversationId,
      destination,
      turnId: activeSessionId,
      sliceId: 1,
      state: "paused",
      resumeReason: "yield",
      source: createSlackSourceForTest("C9TIMEFAIL"),
      piMessages: turnPiMessages("please keep working"),
    });
    const queue = createConversationWorkQueueTestAdapter();
    queue.rejectSends();
    const { slackRuntime } = createRuntime({
      queue,
      services: {
        agentRunner: neverRunAgentRunner(),
      },
    });

    const slackThread = await createTestSlackThread(testApp(), {
      id: conversationId,
      state: createAwaitingContinuationState({ activeSessionId }),
    });

    const followUp = createTestMessage({
      id: "msg-retry-fail",
      slackThreadId: conversationId,
      text: "what happened?",
      isMention: true,
    });
    await slackRuntime.handleNewMention(slackThread, followUp, {
      conversationId: slackThread.id,
      destination,
    });

    expect(queue.queuedMessages()).toEqual([]);
    await expect(
      getTurnRecord(
        testApp(),
        conversationId,
        buildDeterministicTurnId(followUp.id),
      ),
    ).resolves.toBeUndefined();
    await expect(
      getTurnRecord(testApp(), conversationId, activeSessionId),
    ).resolves.toMatchObject({ state: "paused" });
    expect(slackThread.posts).toEqual([
      {
        markdown: expect.stringContaining(
          "I ran into an internal error while processing that.",
        ),
      },
    ]);
  });
});
