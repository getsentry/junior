import type { ThreadMessage } from "@/chat/state/thread";
import type { AppContext } from "@/app/context";
import { describe, expect, it, vi } from "vitest";
import {
  createSlackTurnRuntime,
  type SlackTurnRuntimeDependencies,
} from "@/chat/providers/slack/runtime";
import type { SubscribedReplyDecision } from "@/chat/services/subscribed-reply-policy";
import {
  createTestSlackThread,
  createTestMessage,
  createTestDestination,
} from "../../fixtures/slack-harness";
import { patchConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

interface TestState {
  prepared: boolean;
}

function createMockDeps(
  app: AppContext,
  overrides?: Partial<SlackTurnRuntimeDependencies<TestState>>,
): SlackTurnRuntimeDependencies<TestState> {
  return {
    app: app,
    assistantUserName: "test-bot",
    cancelWatches: vi.fn().mockResolvedValue(undefined),
    getBotUserId: () => "U0APP",
    modelId: "test-model",
    now: () => 1700000000000,
    initializeAssistantThread: vi.fn().mockResolvedValue(undefined),
    refreshAssistantThreadContext: vi.fn().mockResolvedValue(undefined),
    onSubscribedMessageSkipped: vi.fn().mockResolvedValue(undefined),
    recordSkippedSteeringMessage: vi.fn().mockResolvedValue(undefined),
    recordSkippedSubscribedTurn: vi.fn().mockResolvedValue(undefined),
    persistPreparedState: vi.fn().mockResolvedValue(undefined),
    prepareTurnState: vi
      .fn()
      .mockResolvedValue({ prepared: true } satisfies TestState),
    executeSlackTurn: vi.fn().mockResolvedValue(undefined),
    decideSubscribedReply: vi.fn().mockResolvedValue({
      shouldReply: true,
      reason: "test",
    } satisfies SubscribedReplyDecision),
    getPreparedThreadMessages: vi.fn(() => []),
    ...overrides,
  };
}

async function turnFailureCodes(threadId: string) {
  return (await testApp().stores.events.loadHistory(threadId)).flatMap(
    (event) =>
      event.data.type === "turn_failed" ? [event.data.failureCode] : [],
  );
}

describe("createSlackTurnRuntime", () => {
  describe("handleNewMention", () => {
    it("subscribes thread and calls executeSlackTurn with explicitMention: true", async () => {
      const deps = createMockDeps(testApp());
      const runtime = createSlackTurnRuntime<TestState>(deps);
      const slackThread = await createTestSlackThread(testApp(), {});
      const message = createTestMessage({ text: "hey bot" });

      await runtime.handleNewMention(slackThread, message, {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
      });

      expect(slackThread.subscribeCalls).toBe(1);
      expect(deps.executeSlackTurn).toHaveBeenCalledWith(
        slackThread,
        message,
        expect.objectContaining({
          explicitMention: true,
          onToolInvocation: expect.any(Function),
          queuedMessages: [],
        }),
      );
    });

    it("forwards queued SDK context as ordered turn messages", async () => {
      const deps = createMockDeps(testApp());
      const runtime = createSlackTurnRuntime<TestState>(deps);
      const slackThread = await createTestSlackThread(testApp(), {});
      const skipped = createTestMessage({
        id: "m-skipped",
        text: "<@U0APP> first queued bit",
        isMention: true,
      });
      const latest = createTestMessage({
        id: "m-latest",
        text: "<@U0APP> latest queued bit",
        isMention: true,
      });

      await runtime.handleNewMention(slackThread, latest, {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
        messageContext: {
          skipped: [skipped],
          totalSinceLastHandler: 2,
        },
      });

      expect(deps.executeSlackTurn).toHaveBeenCalledWith(
        slackThread,
        latest,
        expect.objectContaining({
          queuedMessages: [
            {
              explicitMention: true,
              message: skipped,
              rawText: "<@U0APP> first queued bit",
              userText: "first queued bit",
            },
          ],
        }),
      );
    });

    it.each([
      {
        name: "suppresses the fallback before ack while the mailbox can retry",
        ackBeforeFailure: false,
        isFinalAttempt: false,
        shouldPostFallback: false,
      },
      {
        name: "posts the fallback after ack even before the final attempt",
        ackBeforeFailure: true,
        isFinalAttempt: false,
        shouldPostFallback: true,
      },
      {
        name: "posts the fallback on the final attempt",
        ackBeforeFailure: false,
        isFinalAttempt: true,
        shouldPostFallback: true,
      },
    ])(
      "$name",
      async ({ ackBeforeFailure, isFinalAttempt, shouldPostFallback }) => {
        const deps = createMockDeps(testApp(), {
          executeSlackTurn: vi.fn(async (_thread, _message, hooks) => {
            if (ackBeforeFailure) {
              await hooks.ack?.();
            }
            throw new Error("turn failed");
          }),
        });
        const runtime = createSlackTurnRuntime<TestState>(deps);
        const slackThread = await createTestSlackThread(testApp(), {});
        const message = createTestMessage({ id: "m-failed-turn" });

        await runtime.handleNewMention(slackThread, message, {
          conversationId: slackThread.id,
          destination: createTestDestination(slackThread),
          isFinalAttempt,
        });

        expect(await turnFailureCodes(slackThread.id)).toEqual(
          shouldPostFallback ? ["agent_run_failed"] : [],
        );
        expect(slackThread.posts).toHaveLength(shouldPostFallback ? 1 : 0);
        expect(
          slackThread.posts.some((post) =>
            JSON.stringify(post).includes(
              "I ran into an internal error while processing that. " +
                "Reference: `event_id=",
            ),
          ),
        ).toBe(shouldPostFallback);
      },
    );
  });

  describe("handleSubscribedMessage", () => {
    it("skips non-mention replies before prepare when passive-routing is off", async () => {
      const configured = patchConfig(testApp(), { experimental: {} });
      const deps = createMockDeps(configured, {
        decideSubscribedReply: vi.fn().mockResolvedValue({
          shouldReply: false,
          reason: "passive_disabled:passive-routing",
        }),
      });
      const runtime = createSlackTurnRuntime<TestState>(deps);
      const slackThread = await createTestSlackThread(configured, {});
      const message = createTestMessage({
        text: "what did you just say?",
        isMention: false,
      });

      await runtime.handleSubscribedMessage(slackThread, message, {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
      });

      expect(deps.prepareTurnState).not.toHaveBeenCalled();
      expect(deps.decideSubscribedReply).toHaveBeenCalledWith(
        expect.objectContaining({
          isExplicitMention: false,
          text: "what did you just say?",
        }),
      );
      expect(deps.recordSkippedSubscribedTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: {
            shouldReply: false,
            reason: "passive_disabled:passive-routing",
          },
        }),
      );
      expect(deps.executeSlackTurn).not.toHaveBeenCalled();
    });

    it("does not unsubscribe the thread when resource cleanup fails", async () => {
      const cleanupError = new Error("resource cleanup failed");
      const deps = createMockDeps(testApp(), {
        cancelWatches: vi.fn().mockRejectedValue(cleanupError),
        decideSubscribedReply: vi.fn().mockResolvedValue({
          shouldReply: false,
          shouldUnsubscribe: true,
          reason: "explicit stop",
        }),
      });
      const runtime = createSlackTurnRuntime<TestState>(deps);
      const slackThread = await createTestSlackThread(testApp(), {});
      const message = createTestMessage({});
      await slackThread.subscribe();

      await expect(
        runtime.handleSubscribedMessage(slackThread, message, {
          conversationId: slackThread.id,
          destination: createTestDestination(slackThread),
        }),
      ).resolves.toBeUndefined();

      expect(deps.cancelWatches).toHaveBeenCalledWith({
        conversationId: slackThread.id,
      });
      expect(slackThread.subscribed).toBe(true);
      expect(slackThread.posts).toHaveLength(1);
      expect(slackThread.posts).not.toContain(
        "Understood. I'll stay out of this thread unless someone @mentions me again.",
      );
    });

    it("removes the leading bot mention before preparing the turn", async () => {
      const deps = createMockDeps(testApp(), {
        getBotUserId: () => "U123",
      });
      const runtime = createSlackTurnRuntime<TestState>(deps);
      const slackThread = await createTestSlackThread(testApp(), {});
      const message = createTestMessage({
        text: "<@U123> stripped text",
        isMention: true,
      });

      await runtime.handleSubscribedMessage(slackThread, message, {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
      });

      expect(deps.prepareTurnState).toHaveBeenCalledWith(
        expect.objectContaining({
          text: {
            rawText: "<@U123> stripped text",
            userText: "stripped text",
          },
        }),
      );
    });

    it("passes the saved thread messages to decideSubscribedReply", async () => {
      const deps = createMockDeps(testApp(), {
        getPreparedThreadMessages: vi.fn((): ThreadMessage[] => [
          {
            id: "1700000000.100",
            role: "assistant",
            text: "earlier answer",
            createdAtMs: 0,
            meta: { slackTs: "1700000000.100" },
          },
        ]),
      });
      const runtime = createSlackTurnRuntime<TestState>(deps);
      const slackThread = await createTestSlackThread(testApp(), {});
      const message = createTestMessage({
        id: "1700000000.200",
        text: "follow-up",
      });

      await runtime.handleSubscribedMessage(slackThread, message, {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
      });

      expect(deps.decideSubscribedReply).toHaveBeenCalledWith(
        expect.objectContaining({
          route: {
            messages: [
              expect.objectContaining({
                isAssistant: true,
                text: "earlier answer",
              }),
            ],
            latest: expect.objectContaining({ text: "follow-up" }),
          },
        }),
      );
    });
  });

  describe("handleAssistantThreadStarted", () => {
    it("calls initializeAssistantThread with correct fields", async () => {
      const deps = createMockDeps(testApp());
      const runtime = createSlackTurnRuntime<TestState>(deps);

      await runtime.handleAssistantThreadStarted({
        slackThreadId: "T-1",
        channelId: "C-1",
        threadTs: "1700000000.000",
        userId: "U-1",
      });

      expect(deps.initializeAssistantThread).toHaveBeenCalledWith({
        slackThreadId: "T-1",
        channelId: "C-1",
        threadTs: "1700000000.000",
        sourceChannelId: undefined,
      });
    });
  });

  describe("handleAssistantContextChanged", () => {
    it("calls refreshAssistantThreadContext with correct fields", async () => {
      const deps = createMockDeps(testApp());
      const runtime = createSlackTurnRuntime<TestState>(deps);

      await runtime.handleAssistantContextChanged({
        slackThreadId: "T-2",
        channelId: "C-2",
        threadTs: "1700000000.100",
        userId: "U-2",
      });

      expect(deps.refreshAssistantThreadContext).toHaveBeenCalledWith({
        slackThreadId: "T-2",
        channelId: "C-2",
        threadTs: "1700000000.100",
        sourceChannelId: undefined,
      });
    });

    it("forwards source channel context when provided", async () => {
      const deps = createMockDeps(testApp());
      const runtime = createSlackTurnRuntime<TestState>(deps);

      await runtime.handleAssistantContextChanged({
        slackThreadId: "T-2",
        channelId: "D-assistant",
        threadTs: "1700000000.100",
        userId: "U-2",
        context: {
          channelId: "C-source",
        },
      });

      expect(deps.refreshAssistantThreadContext).toHaveBeenCalledWith({
        slackThreadId: "T-2",
        channelId: "D-assistant",
        threadTs: "1700000000.100",
        sourceChannelId: "C-source",
      });
    });
  });
});
