import { getAppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { completedAgentRun } from "@/chat/runtime/agent-run-outcome";
import { loadConfig } from "@/config";
import {
  deliverAssistantMessagesForTest,
  createTestTurnExecution,
  neverRunAgentRunner,
} from "../../../fixtures/agent-runner";
import { installTestAppContext } from "../../../fixtures/app-context";
import { getCapturedSlackApiCalls } from "../../../msw/handlers/slack-api";
import { useDatabase } from "../../../fixtures/sql";

useDatabase();

const TEST_SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const;

function testSlackSource(threadTs: string) {
  return createSlackSource({
    teamId: TEST_SLACK_DESTINATION.teamId,
    channelId: TEST_SLACK_DESTINATION.channelId,
    threadTs,
    visibility: "private",
  });
}

function makeDiagnostics() {
  return {
    assistantMessageCount: 0,
    // A real agent run reports its failure and sets the event ID.
    eventId: "0123456789abcdef0123456789abcdef",
    modelId: "fake-agent-model",
    outcome: "execution_failure" as const,
    toolCalls: [],
    toolErrorCount: 0,
    toolResultCount: 0,
    usedPrimaryText: false,
  };
}

function successfulAgentRun(text: string) {
  return completedAgentRun({
    text,
    diagnostics: {
      assistantMessageCount: 1,
      modelId: "fake-agent-model",
      outcome: "success",
      toolCalls: [],
      toolErrorCount: 0,
      toolResultCount: 0,
      usedPrimaryText: true,
    },
  });
}

describe("Slack resume result handling", () => {
  beforeEach(() => {
    installTestAppContext({
      config: loadConfig({
        env: process.env,
        options: { state: { adapter: "memory" } },
      }),
    });
  });

  it("posts the safe fallback when failure-state persistence fails", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");
    const conversationId = "slack:T123:C123:1700000000.009";
    const turnId = "turn_1700000000_009";

    await expect(
      resumeSlackTurn({
        app: getAppContext(),
        sendPluginTask: createVercelPluginTaskSender(getAppContext()),
        messageText: "Resume the failed turn",
        channelId: "C123",
        threadTs: "1700000000.009",
        inputMessageIds: ["msg.9"],
        conversationId,
        turnId,
        run: {
          credentialContext: {
            actor: { type: "user", userId: "U123" },
          },
          destination: TEST_SLACK_DESTINATION,
          source: testSlackSource("1700000000.009"),
          actor: { platform: "slack", teamId: "T123", userId: "U123" },
        },
        executeTurn: createTestTurnExecution(getAppContext(), {
          run: async () => {
            throw new Error("resume failed");
          },
        }),
        onFailure: async () => {
          throw new Error("failure state unavailable");
        },
      }),
    ).rejects.toThrow("failure state unavailable");

    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          channel: "C123",
          thread_ts: "1700000000.009",
          text: expect.stringContaining(
            "I ran into an internal error while processing that.",
          ),
        }),
      }),
    ]);

    const lifecycle = (
      await getAppContext().stores.events.loadHistory(conversationId)
    ).filter((event) => event.data.type.startsWith("turn_"));
    expect(lifecycle.map((event) => event.data)).toEqual([
      expect.objectContaining({
        type: "turn_started",
        turnId,
        inputMessageIds: ["msg.9"],
        surface: "slack",
      }),
      expect.objectContaining({
        type: "turn_failed",
        turnId,
        failureCode: "persistence_failed",
      }),
    ]);
  });

  it("fails before the Slack status and the agent when the credential actor is not the Actor", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");

    await resumeSlackTurn({
      app: getAppContext(),
      sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      messageText: "Continue the original request",
      conversationId: "slack:C123:1700000000.015",
      turnId: "turn-invalid-resume-actor",
      channelId: "C123",
      threadTs: "1700000000.015",
      initialText: "Connected. Continuing...",
      initialStatus: { text: "Continuing request" },
      run: {
        credentialContext: {
          actor: { type: "user", userId: "U456" },
        },
        destination: TEST_SLACK_DESTINATION,
        source: testSlackSource("1700000000.015"),
        actor: { platform: "slack", teamId: "T123", userId: "U123" },
      },
      executeTurn: createTestTurnExecution(
        getAppContext(),
        neverRunAgentRunner(),
      ),
    });

    expect(getCapturedSlackApiCalls("assistant.threads.setStatus")).toEqual([]);
    expect(
      getCapturedSlackApiCalls("chat.postMessage").map(
        (call) => call.params["text"],
      ),
    ).toEqual([
      expect.stringContaining(
        "I ran into an internal error while processing that.",
      ),
    ]);
  });

  it("binds the Slack thread to the Conversation of a resumed dispatch", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");
    const threadTs = "1700000000.007";
    const conversationId = "agent-dispatch:resume-binding";

    await resumeSlackTurn({
      app: getAppContext(),
      sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      messageText: "continue this turn",
      conversationId,
      turnId: "turn-resume-dispatch-binding",
      channelId: "C123",
      threadTs,
      run: {
        credentialContext: {
          actor: { type: "user", userId: "U123" },
        },
        destination: TEST_SLACK_DESTINATION,
        dispatch: { id: "resume-binding" },
        source: testSlackSource(threadTs),
        actor: { platform: "slack", teamId: "T123", userId: "U123" },
      },
      executeTurn: createTestTurnExecution(getAppContext(), {
        run: async (run) => {
          await deliverAssistantMessagesForTest(run, [{ text: "Done." }]);
          return successfulAgentRun("Done.");
        },
      }),
    });

    const posts = getCapturedSlackApiCalls("chat.postMessage");
    expect(posts.map((call) => call.params["text"])).toEqual(["Done."]);
    expect(JSON.stringify(posts[0]?.params["blocks"])).toContain(
      conversationId,
    );
    // A later message in the thread reaches the Conversation of the dispatch.
    await expect(
      getAppContext().stores.conversations.getConversationIdByProviderConversation(
        {
          provider: "slack",
          providerDestinationId: "C123",
          providerTenantId: "T123",
          providerConversationId: threadTs,
        },
      ),
    ).resolves.toBe(conversationId);
  });

  it("posts an auth pause notice with the conversation footer", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");

    await resumeSlackTurn({
      app: getAppContext(),
      sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      messageText: "continue this turn",
      conversationId: "conversation-auth-pause",
      turnId: "turn-auth-pause",
      channelId: "C123",
      threadTs: "1700000000.008",
      initialText: "",
      run: {
        credentialContext: {
          actor: { type: "user", userId: "U123" },
        },
        destination: TEST_SLACK_DESTINATION,
        source: testSlackSource("1700000000.008"),
        actor: { platform: "slack", teamId: "T123", userId: "U123" },
      },
      executeTurn: createTestTurnExecution(getAppContext(), {
        run: async () => ({
          status: "awaiting_auth" as const,
          providerDisplayName: "Eval Auth",
        }),
      }),
      onAuthPause: async () => undefined,
    });

    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          channel: "C123",
          thread_ts: "1700000000.008",
          text: expect.stringContaining("Eval Auth"),
          blocks: expect.any(Array),
        }),
      }),
    ]);
    expect(
      JSON.stringify(
        getCapturedSlackApiCalls("chat.postMessage")[0]?.params["blocks"],
      ),
    ).toContain("conversation-auth-pause");
  });

  it("replaces an execution-failure result before Slack planning", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");

    await resumeSlackTurn({
      app: getAppContext(),
      sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      messageText: "Continue the original request",
      conversationId: "slack:C123:1700000000.006",
      turnId: "turn-resume-execution-failure",
      channelId: "C123",
      threadTs: "1700000000.006",
      initialText: "Connected. Continuing...",
      run: {
        credentialContext: {
          actor: { type: "user", userId: "U123" },
        },
        destination: TEST_SLACK_DESTINATION,
        source: testSlackSource("1700000000.006"),
        actor: { platform: "slack", teamId: "T123", userId: "U123" },
      },
      executeTurn: createTestTurnExecution(getAppContext(), {
        run: async () =>
          completedAgentRun({ text: "", diagnostics: makeDiagnostics() }),
      }),
    });

    expect(getCapturedSlackApiCalls("chat.postMessage").at(-1)?.params).toEqual(
      expect.objectContaining({
        channel: "C123",
        thread_ts: "1700000000.006",
        text: expect.stringContaining(
          "I ran into an internal error while processing that.",
        ),
      }),
    );
  });

  it("keeps the delivered reply when the result commit fails", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");
    const onFailure = vi.fn(async () => undefined);

    await expect(
      resumeSlackTurn({
        app: getAppContext(),
        sendPluginTask: createVercelPluginTaskSender(getAppContext()),
        messageText: "continue this turn",
        conversationId: "slack:C123:1700000000.011",
        turnId: "turn-resume-commit-fail",
        channelId: "C123",
        threadTs: "1700000000.011",
        run: {
          credentialContext: {
            actor: { type: "user", userId: "U123" },
          },
          destination: TEST_SLACK_DESTINATION,
          source: testSlackSource("1700000000.011"),
          actor: { platform: "slack", teamId: "T123", userId: "U123" },
        },
        executeTurn: createTestTurnExecution(getAppContext(), {
          run: async (run) => {
            await deliverAssistantMessagesForTest(run, [
              { text: "Final resumed answer" },
            ]);
            return successfulAgentRun("Final resumed answer");
          },
        }),
        commitResult: async () => {
          throw new Error("state write failed");
        },
        onFailure,
      }),
    ).rejects.toThrow("state write failed");

    expect(onFailure).not.toHaveBeenCalled();
    expect(
      getCapturedSlackApiCalls("chat.postMessage").map(
        (call) => call.params["text"],
      ),
    ).toEqual([expect.stringContaining("Final resumed answer")]);
  });

  it("runs failure handling when suspended continuation scheduling fails", async () => {
    const { resumeSlackTurn } = await import("@/chat/providers/slack/resume");
    const onFailure = vi.fn(async () => undefined);

    await resumeSlackTurn({
      app: getAppContext(),
      sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      messageText: "continue this turn",
      conversationId: "slack:C123:1700000000.014",
      turnId: "turn-resume-suspend-fail",
      channelId: "C123",
      threadTs: "1700000000.014",
      run: {
        credentialContext: {
          actor: { type: "user", userId: "U123" },
        },
        destination: TEST_SLACK_DESTINATION,
        source: testSlackSource("1700000000.014"),
        actor: { platform: "slack", teamId: "T123", userId: "U123" },
      },
      executeTurn: createTestTurnExecution(getAppContext(), {
        run: async () => ({
          status: "suspended" as const,
          reason: "yield" as const,
          resumeVersion: 3,
        }),
      }),
      onSuspend: async () => {
        throw new Error("continuation scheduling failed");
      },
      onFailure,
    });

    expect(onFailure).toHaveBeenCalledOnce();
    expect(
      getCapturedSlackApiCalls("chat.postMessage").map(
        (call) => call.params["text"],
      ),
    ).toEqual([
      expect.stringContaining(
        "I ran into an internal error while processing that.",
      ),
    ]);
  });
});
