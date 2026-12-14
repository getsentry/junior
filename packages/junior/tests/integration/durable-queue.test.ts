import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { createThreadWork } from "@/chat/app/thread-work";
import { SLACK_STOP_ACK } from "@/chat/ingress/slack-stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import {
  commitAcceptedReply,
  loadThreadProjection,
} from "@/threads/projection";
import { runWithTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import {
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import type { PiMessage } from "@/core/model/pi-messages";
import { coerceThreadState } from "@/chat/state/thread";
import { hydrateThreadMessages } from "@/threads/messages";
import { recoverThreadWork } from "@/chat/task-execution/heartbeat";
import {
  appendAndEnqueueInboundMessage,
  THREAD_WORK_LEASE_TTL_MS,
  getThreadWorkState,
  requestThreadWork,
  startThreadWork,
} from "@/chat/task-execution/store";
import {
  getTurnRecord,
  LOST_WORKER_RESUME_MESSAGE,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import { processThreadQueueMessage } from "@/chat/task-execution/vercel-callback";
import {
  THREAD_ID,
  SLACK_DESTINATION,
  createThreadWorkQueueTestAdapter,
  SLACK_BOT_USER_ID,
  createSlackAdapterFixture,
  deferred,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../fixtures/thread-work";
import {
  almostSpentStartedAtMs,
  expectAnotherPersonsTurn,
  expectAssistantInSql,
  expectNextTurn,
  expectTerminalTurn,
  expireDeadWorkerLease,
  expireLiveWorkerLease,
  requestBudgetMs,
} from "../fixtures/durable-queue";
import {
  chatPostMessageOk,
  threadsRepliesPage,
} from "../fixtures/slack/factories/api";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import {
  queueSlackApiResponse,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { createModelStream } from "../fixtures/model-stream";
import { createModelAgentRunner } from "../fixtures/agent-runner";
import { createEventInboundMessage } from "@/chat/events/notification";
import { threadTurnIdForMessage } from "@/threads/web-input";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

async function slack(options: { modelStream?: AgentRequestStreamFn } = {}) {
  const app = testApp();
  const state = app.state;
  await state.connect();
  const wakes = createThreadWorkQueueTestAdapter();
  const adapter = createSlackAdapterFixture();
  const modelStream =
    options.modelStream ??
    createModelStream([{ type: "text", text: "Deploy checked." }]);
  const agentRunner = createModelAgentRunner(app, modelStream);
  const work = createThreadWork({
    app: app,
    agentRunner,
    conversationStore: app.stores.conversations,
    getSlackAdapter: () => adapter,
    queue: wakes,
    sendPluginTask: createVercelPluginTaskSender(app),
    services: { agentRunner },
  });
  return {
    app,
    state,
    wakes,
    replies: () =>
      slackApiOutbox
        .messages()
        .map((call) => call.params["text"])
        .filter((text): text is string => typeof text === "string"),
    next: async (requestStartedAtMs?: number) => {
      const process = async () =>
        await processThreadQueueMessage(app, wakes.takeMessage(), {
          queue: wakes,
          run: work.run,
        });
      return requestStartedAtMs === undefined
        ? await process()
        : await runWithTurnRequestDeadline(app, process, requestStartedAtMs);
    },
    send: async (
      input: {
        eventType?: "app_mention" | "message";
        text?: string;
        threadTs?: string;
        ts?: string;
        user?: string;
      } = {},
    ) =>
      await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(
          slackEnvelope({
            text: `<@${SLACK_BOT_USER_ID}> inspect the deploy`,
            ...input,
          }),
        ),
        services: {
          app: app,
          getSlackAdapter: () => adapter,
          queue: wakes,
          runtime: work.runtime,
          state,
        },
      }),
  };
}

async function seedDeadWorkerResidue(
  mode: "paused" | "running",
  options: {
    errorMessage?: string;
    lostWorkerResumeCount?: number;
    reason?: "retry" | "timeout";
    sliceId?: number;
  } = {},
) {
  const { reason = "timeout", ...overrides } = options;
  const turnId = "turn_1712345_0001";
  const assistant = fauxAssistantMessage("checking");
  assistant.timestamp = 2;
  assistant.content.push({
    type: "toolCall",
    id: "call-1",
    name: "systemTime",
    arguments: {},
  });
  const messages: PiMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "inspect the deploy" }],
      timestamp: 1,
    },
    assistant,
    {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "systemTime",
      content: [{ type: "text", text: "ok" }],
      isError: false,
      timestamp: 3,
    },
  ];
  const checkpoint = {
    conversationId: THREAD_ID,
    turnId,
    sliceId: 1,
    modelId: "test-model",
    messages,
    destination: SLACK_DESTINATION,
    source: createSlackSource({
      teamId: SLACK_DESTINATION.teamId,
      channelId: SLACK_DESTINATION.channelId,
      threadTs: "1712345.0001",
      visibility: "private",
    }),
    surface: "slack" as const,
    maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
    ...overrides,
  };
  if (mode === "paused") {
    await saveTurnCheckpoint(testApp(), { ...checkpoint, mode, reason });
  } else {
    await saveTurnCheckpoint(testApp(), { ...checkpoint, mode });
  }
  await persistThreadStateById(testApp(), THREAD_ID, {
    conversation: {
      schemaVersion: 1,
      messages: [
        {
          id: "1712345.0001",
          role: "user",
          text: "inspect the deploy",
          createdAtMs: 1,
          author: { userId: "U123" },
        },
      ],
      processing: { activeTurnId: turnId },
      vision: { byFileId: {} },
    },
  });
  return turnId;
}

describe("durable queue contract", () => {
  beforeEach(async () => {
    resetSlackApiMockState();
  });
  afterEach(async () => {
    resetSlackApiMockState();
  });

  describe("happy path", () => {
    it("runs one mention to one reply and leaves the conversation free", async () => {
      const q = await slack({
        modelStream: createModelStream([
          { type: "text", text: "Deploy checked." },
          { type: "text", text: "Deploy checked." },
        ]),
      });
      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      await expect(q.next()).resolves.toEqual({ status: "completed" });

      await expectTerminalTurn(q, {
        turnId: "turn_1712345_0001",
        state: "completed",
        replies: ["Deploy checked."],
      });
      await expectNextTurn(q, "1712345.0010");
    });

    it("publishes a resource wake from a channel-level Slack Location", async () => {
      const watchConversationId = "agent-dispatch:watch-1";
      const q = await slack({
        modelStream: createModelStream([
          { type: "text", text: "The subscribed check failed." },
          { type: "text", text: "The subscribed check recovered." },
          { type: "toolCall", name: "systemTime", arguments: {} },
          { type: "text", text: "Deploy checked.", waitFor: "abort" },
          { type: "text", text: "Deploy checked." },
          { type: "toolCall", name: "systemTime", arguments: {} },
          { type: "text", text: "Never sent.", waitFor: "abort" },
        ]),
      });
      const store = q.app.stores.conversations;
      await store.recordActivity({
        conversationId: watchConversationId,
        destination: SLACK_DESTINATION,
        nowMs: 1_000,
        sessionSource: createSlackSource({
          teamId: SLACK_DESTINATION.teamId,
          channelId: SLACK_DESTINATION.channelId,
          visibility: "public",
        }),
        source: "event",
        visibility: "public",
      });
      const message = createEventInboundMessage({
        event: {
          eventKey: "checks-failed-1",
          eventType: "pull_request.checks.failed",
          identifier: "getsentry/junior#1563",
          namespace: "github",
          occurredAtMs: 1_100,
          trustedSummary: "The subscribed check failed.",
        },
        receivedAtMs: 1_100,
        subscription: {
          conversationId: watchConversationId,
          id: "resource-subscription-channel-1",
        },
        text: "The subscribed check failed.",
      });
      await appendAndEnqueueInboundMessage(q.app, {
        message,
        queue: q.wakes,
        state: q.state,
      });
      queueSlackApiResponse("chat.postMessage", {
        body: chatPostMessageOk({ ts: "1712345.0042" }),
      });

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      const turnId = threadTurnIdForMessage(message.inboundMessageId);
      const posts = slackApiOutbox.messages();
      expect(posts).toHaveLength(1);
      expect(posts[0]?.params).toMatchObject({
        channel: SLACK_DESTINATION.channelId,
        text: "The subscribed check failed.",
      });
      expect(posts[0]?.params).not.toHaveProperty("thread_ts");
      await expect(
        getTurnRecord(q.app, watchConversationId, turnId),
      ).resolves.toMatchObject({
        actors: [{ platform: "system", name: "event" }],
        state: "completed",
        surface: "slack",
      });
      await expect(
        store.getConversationIdByProviderConversation({
          provider: "slack",
          providerDestinationId: SLACK_DESTINATION.channelId,
          providerTenantId: SLACK_DESTINATION.teamId,
          providerConversationId: "1712345.0042",
        }),
      ).resolves.toBe(watchConversationId);
      const conversation = coerceThreadState(
        await getPersistedThreadState(q.app, watchConversationId),
      );
      await hydrateThreadMessages(q.app, {
        conversation,
        conversationId: watchConversationId,
      });
      expect(conversation.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "assistant",
            text: "The subscribed check failed.",
            meta: expect.objectContaining({
              replied: true,
              slackTs: "1712345.0042",
              source: "slack",
            }),
          }),
        ]),
      );

      const followUp = createEventInboundMessage({
        event: {
          eventKey: "checks-recovered-1",
          eventType: "pull_request.checks.recovered",
          identifier: "getsentry/junior#1563",
          namespace: "github",
          occurredAtMs: 200_000,
          trustedSummary: "The subscribed check recovered.",
        },
        receivedAtMs: 200_000,
        subscription: {
          conversationId: watchConversationId,
          id: "resource-subscription-channel-1",
        },
        text: "The subscribed check recovered.",
      });
      await appendAndEnqueueInboundMessage(q.app, {
        message: followUp,
        queue: q.wakes,
        state: q.state,
      });
      queueSlackApiResponse("chat.postMessage", {
        body: chatPostMessageOk({ ts: "1712345.0043" }),
      });

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      const followUpPosts = slackApiOutbox.messages();
      expect(followUpPosts).toHaveLength(2);
      expect(followUpPosts[1]?.params).toMatchObject({
        channel: SLACK_DESTINATION.channelId,
        thread_ts: "1712345.0042",
      });

      await q.send({ threadTs: "1712345.0042", ts: "1712345.0050" });
      await expect(
        q.next(almostSpentStartedAtMs(q.app, 2_500)),
      ).resolves.toEqual({
        status: "yielded",
      });
      const replyTurnId = "turn_1712345_0050";
      await expect(
        getTurnRecord(q.app, watchConversationId, replyTurnId),
      ).resolves.toMatchObject({ state: "paused", resumeReason: "timeout" });

      queueSlackApiResponse("chat.postMessage", {
        body: chatPostMessageOk({ ts: "1712345.0051" }),
      });
      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expect(
        getTurnRecord(q.app, watchConversationId, replyTurnId),
      ).resolves.toMatchObject({ state: "completed" });
      const replyPosts = slackApiOutbox.messages();
      expect(replyPosts).toHaveLength(3);
      expect(replyPosts[2]?.params).toMatchObject({
        channel: SLACK_DESTINATION.channelId,
        text: "Deploy checked.",
        thread_ts: "1712345.0042",
      });

      await q.send({ threadTs: "1712345.0042", ts: "1712345.0060" });
      await expect(
        q.next(almostSpentStartedAtMs(q.app, 2_500)),
      ).resolves.toEqual({
        status: "yielded",
      });
      const lostTurnId = "turn_1712345_0060";
      const lostTurn = await getTurnRecord(
        q.app,
        watchConversationId,
        lostTurnId,
      );
      if (lostTurn?.state !== "paused") throw new Error("expected paused turn");
      await saveTurnCheckpoint(q.app, {
        maxSlicesPerTurn: q.app.config.bot.maxSlicesPerTurn,
        conversationId: watchConversationId,
        errorMessage: LOST_WORKER_RESUME_MESSAGE,
        lostWorkerResumeCount: 1,
        messages: lostTurn.piMessages,
        mode: "paused",
        reason: "retry",
        sliceId: lostTurn.sliceId,
        source: lostTurn.source,
        turnId: lostTurnId,
      });

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expect(
        getTurnRecord(q.app, watchConversationId, lostTurnId),
      ).resolves.toMatchObject({ state: "failed" });
      const failurePosts = slackApiOutbox.messages();
      expect(failurePosts).toHaveLength(4);
      expect(failurePosts[3]?.params).toMatchObject({
        channel: SLACK_DESTINATION.channelId,
        text: expect.stringContaining("I ran into an internal error"),
        thread_ts: "1712345.0042",
      });
      expect(JSON.stringify(failurePosts[3]?.params["blocks"])).toContain(
        watchConversationId,
      );
    }, 30_000);
  });

  describe("long turn survives host limit", () => {
    it("re-parks when a later attempt times out before any new work is saved", async () => {
      const q = await slack({
        modelStream: createModelStream([
          { type: "toolCall", name: "systemTime", arguments: {} },
          { type: "text", text: "Deploy checked.", waitFor: "abort" },
          { type: "text", text: "Deploy checked.", waitFor: "abort" },
          { type: "text", text: "Deploy checked." },
          { type: "text", text: "Deploy checked." },
        ]),
      });

      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      await expect(
        q.next(almostSpentStartedAtMs(q.app, 2_500)),
      ).resolves.toEqual({
        status: "yielded",
      });

      const turnId = "turn_1712345_0001";
      await expect(
        getTurnRecord(q.app, THREAD_ID, turnId),
      ).resolves.toMatchObject({
        state: "paused",
        resumeReason: "timeout",
        turnId,
      });
      const afterYield = await getThreadWorkState({
        conversationId: THREAD_ID,
        state: q.state,
      });
      expect(afterYield).toMatchObject({
        needsRun: true,
        execution: { status: "paused" },
      });
      expect(afterYield?.lease).toBeUndefined();
      expect(q.replies()).toHaveLength(0);
      expect(q.wakes.hasQueuedMessages()).toBe(true);

      await expect(
        q.next(almostSpentStartedAtMs(q.app, 2_500)),
      ).resolves.toEqual({
        status: "yielded",
      });
      await expect(
        getTurnRecord(q.app, THREAD_ID, turnId),
      ).resolves.toMatchObject({
        state: "paused",
        resumeReason: "timeout",
        turnId,
      });
      expect(q.replies()).toHaveLength(0);
      expect(q.wakes.hasQueuedMessages()).toBe(true);

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expectTerminalTurn(q, {
        turnId,
        state: "completed",
        replies: ["Deploy checked."],
      });
      await expectAssistantInSql(q.app, "Deploy checked.");
      await expectNextTurn(q, "1712345.0012");
    }, 30_000);
  });

  describe("another person's mention", () => {
    it("starts its own Turn after the execution slice times out instead of steering that Turn", async () => {
      const q = await slack();
      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      const otherText = "can you check my deploy too?";
      await expect(
        q.send({
          text: `<@${SLACK_BOT_USER_ID}> ${otherText}`,
          threadTs: "1712345.0001",
          ts: "1712345.0002",
          user: "U0OTHER",
        }),
      ).resolves.toMatchObject({ status: 200 });
      await expect(q.next(almostSpentStartedAtMs(q.app, 0))).resolves.toEqual({
        status: "yielded",
      });
      const turnId = "turn_1712345_0001";
      await expect(
        getTurnRecord(q.app, THREAD_ID, turnId),
      ).resolves.toMatchObject({
        actor: expect.objectContaining({ userId: "U123" }),
        state: "paused",
        resumeReason: "timeout",
      });

      while (q.wakes.hasQueuedMessages()) {
        await q.next();
      }

      await expectAnotherPersonsTurn(q, { endedTurnId: turnId, otherText });
    }, 30_000);

    it("steers the author's own mention into the Turn after the execution slice times out", async () => {
      const q = await slack();
      await q.send();
      await expect(q.next(almostSpentStartedAtMs(q.app, 0))).resolves.toEqual({
        status: "yielded",
      });
      await q.send({
        text: `<@${SLACK_BOT_USER_ID}> check staging too`,
        threadTs: "1712345.0001",
        ts: "1712345.0002",
      });
      while (q.wakes.hasQueuedMessages()) {
        await q.next();
      }
      await expectTerminalTurn(q, {
        turnId: "turn_1712345_0001",
        state: "completed",
        replies: ["Deploy checked."],
      });
    }, 30_000);

    it("ends a running Turn at its next step and starts the other person's Turn", async () => {
      const requested = deferred();
      const release = deferred();
      const q = await slack({
        modelStream: createModelStream([
          {
            type: "toolCall",
            name: "systemTime",
            arguments: {},
            onRequest: () => requested.resolve(),
            waitFor: release.promise,
          },
          { type: "text", text: "Deploy checked." },
        ]),
      });
      const otherText = "can you check my deploy too?";
      const otherMention = {
        text: `<@${SLACK_BOT_USER_ID}> ${otherText}`,
        threadTs: "1712345.0001",
        ts: "1712345.0002",
        user: "U0OTHER",
      };
      queueSlackApiResponse("conversations.replies", {
        body: threadsRepliesPage({
          threadTs: "1712345.0001",
          messages: [
            {
              ts: "1712345.0001",
              thread_ts: "1712345.0001",
              user: "U123",
              text: `<@${SLACK_BOT_USER_ID}> inspect the deploy`,
            },
            { thread_ts: "1712345.0001", ...otherMention },
          ],
        }),
      });
      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      const run = q.next();
      await requested.promise;
      await expect(q.send(otherMention)).resolves.toMatchObject({
        status: 200,
      });
      release.resolve();
      await expect(run).resolves.toEqual({ status: "yielded" });

      const turnId = "turn_1712345_0001";
      await expect(
        getTurnRecord(q.app, THREAD_ID, turnId),
      ).resolves.toMatchObject({ state: "paused", resumeReason: "yield" });

      while (q.wakes.hasQueuedMessages()) {
        await q.next();
      }
      await expectAnotherPersonsTurn(q, { endedTurnId: turnId, otherText });
    }, 30_000);
  });

  describe("stop", () => {
    it("stops a paused turn before its next run can reply", async () => {
      const q = await slack();
      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      await expect(q.next(almostSpentStartedAtMs(q.app, 0))).resolves.toEqual({
        status: "yielded",
      });
      const turnId = "turn_1712345_0001";
      await expect(
        getTurnRecord(q.app, THREAD_ID, turnId),
      ).resolves.toMatchObject({ state: "paused" });

      const stop = {
        eventType: "message" as const,
        text: "stop",
        threadTs: "1712345.0001",
        ts: "1712345.0100",
      };
      await expect(q.send(stop)).resolves.toMatchObject({ status: 200 });
      await expect(q.next()).resolves.toEqual({ status: "completed" });

      await expect(
        getTurnRecord(q.app, THREAD_ID, turnId),
      ).resolves.toMatchObject({ state: "abandoned" });
      expect(q.replies()).toEqual([SLACK_STOP_ACK]);
      await expect(q.next()).resolves.toEqual({ status: "no_work" });
      await expect(
        q.send({
          text: `<@${SLACK_BOT_USER_ID}> check the deploy`,
          threadTs: "1712345.0001",
          ts: "1712345.0050",
        }),
      ).resolves.toMatchObject({ status: 200 });
      await expect(q.next(almostSpentStartedAtMs(q.app, 0))).resolves.toEqual({
        status: "yielded",
      });
      await expect(q.send(stop)).resolves.toMatchObject({ status: 200 });
      await expect(q.next()).resolves.toEqual({ status: "completed" });
      expect(q.replies()).toEqual([SLACK_STOP_ACK, "Deploy checked."]);
      await expect(getThreadStoppedAtMs(q.app, THREAD_ID)).resolves.toBe(
        1_712_345_010,
      );

      await expect(
        q.send({
          text: `<@${SLACK_BOT_USER_ID}> check the next deploy`,
          threadTs: "1712345.0001",
          ts: "1712346.0001",
        }),
      ).resolves.toMatchObject({ status: 200 });
      await expect(q.next(almostSpentStartedAtMs(q.app, 0))).resolves.toEqual({
        status: "yielded",
      });
      await expect(
        getThreadStoppedAtMs(q.app, THREAD_ID),
      ).resolves.toBeUndefined();
    }, 30_000);
  });

  describe("accepted reply is terminal", () => {
    it("completes once when the host deadline hits during Slack accept", async () => {
      const slackSeen = deferred();
      const releaseSlack = deferred();
      queueSlackApiResponse("chat.postMessage", {
        body: chatPostMessageOk({ ts: "1712345.0002" }),
        onRequest: () => slackSeen.resolve(),
        waitFor: releaseSlack.promise,
      });
      const remainingMs = 2_500;
      const startedAtMs = almostSpentStartedAtMs(testApp(), remainingMs);
      const deadlineAtMs = startedAtMs + requestBudgetMs(testApp());
      const q = await slack({
        modelStream: createModelStream([
          { type: "text", text: "Deploy checked." },
          { type: "text", text: "Deploy checked." },
        ]),
      });

      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      const turn = q.next(startedAtMs);
      await slackSeen.promise;
      const waitForDeadlineMs = Math.max(0, deadlineAtMs - Date.now() + 25);
      await new Promise((resolve) => setTimeout(resolve, waitForDeadlineMs));
      releaseSlack.resolve();

      await expect(turn).resolves.toEqual({ status: "completed" });
      await expectTerminalTurn(q, {
        turnId: "turn_1712345_0001",
        state: "completed",
        replies: ["Deploy checked."],
      });
      await expectAssistantInSql(q.app, "Deploy checked.");
      await expectNextTurn(q, "1712345.0008");
    });

    it("completes seeded dead-worker residue after an accepted reply", async () => {
      const turnId = await seedDeadWorkerResidue("running");
      await commitAcceptedReply(testApp(), {
        agentMessage: fauxAssistantMessage("Deploy checked."),
        conversationId: THREAD_ID,
        conversationMessageId: `${turnId}:assistant:1`,
        conversation: {
          schemaVersion: 1,
          messages: [
            {
              id: "1712345.0001",
              role: "user",
              text: "inspect the deploy",
              createdAtMs: 1,
              author: { userId: "U123" },
              meta: { replied: true },
            },
            {
              id: `${turnId}:assistant:1`,
              role: "assistant",
              text: "Deploy checked.",
              createdAtMs: 2,
              author: { isBot: true },
              meta: { replied: true, slackTs: "1712345.0002" },
            },
          ],
          processing: { activeTurnId: turnId },
          vision: { byFileId: {} },
        },
      });
      const q = await slack();
      await requestThreadWork(q.app, {
        conversationId: THREAD_ID,
        destination: SLACK_DESTINATION,
        nowMs: 1_000,
        state: q.state,
      });
      await startThreadWork(q.app, {
        conversationId: THREAD_ID,
        nowMs: 1_000,
        state: q.state,
      });
      await recoverThreadWork(q.app, {
        nowMs: 1_000 + THREAD_WORK_LEASE_TTL_MS,
        queue: q.wakes,
      });

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expectTerminalTurn(q, {
        turnId,
        state: "completed",
        replies: [],
      });
      await expectNextTurn(q, "1712345.0003");
    });
  });

  describe("worker dies mid-run", () => {
    it("resumes from the last save when the worker stops checking in", async () => {
      const turnId = await seedDeadWorkerResidue("running");
      const q = await slack();
      await expireDeadWorkerLease(q);

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expectTerminalTurn(q, {
        turnId,
        state: "completed",
        replies: ["Deploy checked."],
      });
      await expectAssistantInSql(q.app, "Deploy checked.");
    });

    it("fails once when the resumed turn loses its worker again", async () => {
      const turnId = await seedDeadWorkerResidue("running", {
        lostWorkerResumeCount: 1,
      });
      const q = await slack();
      await expireDeadWorkerLease(q);

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      expect(q.wakes.sentRecords()).toHaveLength(1);
      await expectTerminalTurn(q, {
        turnId,
        state: "failed",
        replies: 1,
        error: "lost its worker",
      });
      await expectNextTurn(q, "1712345.0006");
      const next = await loadThreadProjection(q.app, {
        conversationId: THREAD_ID,
      });
      expect(JSON.stringify(next.messages)).toContain(
        "Your previous turn failed before it finished.",
      );
    });

    it("fails once when the resumed turn stops before its first save", async () => {
      const turnId = await seedDeadWorkerResidue("paused", {
        errorMessage: LOST_WORKER_RESUME_MESSAGE,
        lostWorkerResumeCount: 1,
        reason: "retry",
      });
      const q = await slack();
      await expireDeadWorkerLease(q);

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expectTerminalTurn(q, {
        turnId,
        state: "failed",
        replies: 1,
        error: "lost its worker",
      });
      await expectNextTurn(q, "1712345.0006");
    });

    function stall(stalled: { resolve(): void }, release: Promise<void>) {
      return { onRequest: () => stalled.resolve(), waitFor: release };
    }

    it("replies once when a stalled worker comes back after recovery finished the Turn", async () => {
      const stalled = deferred();
      const release = deferred();
      const q = await slack({
        modelStream: createModelStream([
          { type: "toolCall", name: "systemTime", arguments: {} },
          {
            type: "text",
            text: "Stale answer.",
            ...stall(stalled, release.promise),
          },
          { type: "text", text: "Deploy checked." },
          { type: "text", text: "Deploy checked." },
        ]),
      });
      const turnId = "turn_1712345_0001";
      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      const stalledWorker = q.next();
      await stalled.promise;

      await expireLiveWorkerLease(q, THREAD_WORK_LEASE_TTL_MS);
      await expect(q.next()).resolves.toEqual({ status: "completed" });
      release.resolve();
      await stalledWorker;

      await expectTerminalTurn(q, {
        turnId,
        state: "completed",
        replies: ["Deploy checked."],
      });
      await expectNextTurn(q, "1712345.0006");
    }, 30_000);

    it("keeps a failed Turn failed when its stalled worker comes back", async () => {
      const firstStalled = deferred();
      const firstRelease = deferred();
      const secondStalled = deferred();
      const secondRelease = deferred();
      const q = await slack({
        modelStream: createModelStream([
          { type: "toolCall", name: "systemTime", arguments: {} },
          {
            type: "toolCall",
            name: "systemTime",
            arguments: {},
            ...stall(firstStalled, firstRelease.promise),
          },
          {
            type: "toolCall",
            name: "systemTime",
            arguments: {},
            ...stall(secondStalled, secondRelease.promise),
          },
          { type: "text", text: "Deploy checked." },
        ]),
      });
      const turnId = "turn_1712345_0001";
      await expect(q.send()).resolves.toMatchObject({ status: 200 });
      const firstWorker = q.next();
      await firstStalled.promise;
      await expireLiveWorkerLease(q, THREAD_WORK_LEASE_TTL_MS);
      const secondWorker = q.next();
      await secondStalled.promise;
      await expireLiveWorkerLease(q, 2 * THREAD_WORK_LEASE_TTL_MS);
      await expect(q.next()).resolves.toEqual({ status: "completed" });

      secondRelease.resolve();
      await secondWorker;
      firstRelease.resolve();
      await firstWorker;

      await expectTerminalTurn(q, {
        turnId,
        state: "failed",
        replies: 1,
        error: "lost its worker",
      });
      expect(q.replies()[0]).toContain("I ran into an internal error");
      await expectNextTurn(q, "1712345.0006");
    }, 30_000);

    it("fails once when the lost turn has no slice left to resume", async () => {
      const turnId = await seedDeadWorkerResidue("running", {
        sliceId: testApp().config.bot.maxSlicesPerTurn,
      });
      const q = await slack();
      await expireDeadWorkerLease(q);

      await expect(q.next()).resolves.toEqual({ status: "completed" });
      await expectTerminalTurn(q, {
        turnId,
        state: "failed",
        replies: 1,
        error: "lost its worker",
      });
      await expectNextTurn(q, "1712345.0006");
    });
  });
});
