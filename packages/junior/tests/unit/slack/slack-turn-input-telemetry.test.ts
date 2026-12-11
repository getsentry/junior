import { describe, expect, it, vi } from "vitest";
import {
  createSlackTurnRuntime,
  type SlackTurnRuntimeDependencies,
} from "@/chat/providers/slack/runtime";
import { getTurnInputSpanAttributes } from "@/chat/task-execution/turn-telemetry";
import {
  createTestDestination,
  createTestMessage,
  createTestSlackThread,
} from "../../fixtures/slack-harness";
import { useAppContext } from "../../fixtures/app-context";
import { useSentryCapture } from "../../fixtures/sentry";

const testApp = useAppContext();
const sentry = useSentryCapture();

const TURN_STARTED_AT_MS = 1_700_000_010_000;

function createDeps(): SlackTurnRuntimeDependencies<unknown> {
  return {
    app: testApp(),
    assistantUserName: "test-bot",
    cancelWatches: vi.fn().mockResolvedValue(undefined),
    getBotUserId: () => "U0APP",
    modelId: "test-model",
    now: () => TURN_STARTED_AT_MS,
    initializeAssistantThread: vi.fn().mockResolvedValue(undefined),
    refreshAssistantThreadContext: vi.fn().mockResolvedValue(undefined),
    onSubscribedMessageSkipped: vi.fn().mockResolvedValue(undefined),
    recordSkippedSteeringMessage: vi.fn().mockResolvedValue(undefined),
    recordSkippedSubscribedTurn: vi.fn().mockResolvedValue(undefined),
    persistPreparedState: vi.fn().mockResolvedValue(undefined),
    prepareTurnState: vi.fn().mockResolvedValue({}),
    executeSlackTurn: vi.fn().mockResolvedValue(undefined),
    decideSubscribedReply: vi
      .fn()
      .mockResolvedValue({ shouldReply: true, reason: "test" }),
    getPreparedConversationContext: vi.fn(() => undefined),
  };
}

describe("Slack turn input timing", () => {
  it("rounds durations and leaves out negative clock skew", () => {
    expect(
      getTurnInputSpanAttributes(
        {
          count: 3,
          oldestCreatedAtMs: 1_000.4,
          oldestReceivedAtMs: 1_250,
          traceContexts: [],
        },
        1_900,
      ),
    ).toEqual({
      "app.turn.input_count": 3,
      "app.turn.delivery_lag_ms": 250,
      "app.turn.wait_ms": 650,
    });
    expect(
      getTurnInputSpanAttributes(
        {
          count: 1,
          oldestCreatedAtMs: 2_000,
          oldestReceivedAtMs: 1_500,
          traceContexts: [],
        },
        1_000,
      ),
    ).toEqual({ "app.turn.input_count": 1 });
  });

  it.each(["handleNewMention", "handleSubscribedMessage"] as const)(
    "%s measures wait_ms to the chat.turn start",
    async (handler) => {
      const runtime = createSlackTurnRuntime(createDeps());
      const slackThread = await createTestSlackThread(testApp(), {});
      const message = createTestMessage({
        text: "<@U0APP> hey",
        isMention: true,
      });

      await runtime[handler](slackThread, message, {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
        telemetry: {
          count: 2,
          oldestCreatedAtMs: TURN_STARTED_AT_MS - 4_000,
          oldestReceivedAtMs: TURN_STARTED_AT_MS - 3_000,
          traceContexts: [],
        },
      });

      const turn = sentry.spans.find(
        (span) => span.attributes?.["sentry.op"] === "chat.turn",
      );
      expect(turn?.attributes).toEqual(
        expect.objectContaining({
          "app.turn.input_count": 2,
          "app.turn.delivery_lag_ms": 1_000,
          "app.turn.wait_ms": 3_000,
        }),
      );
    },
  );
});
