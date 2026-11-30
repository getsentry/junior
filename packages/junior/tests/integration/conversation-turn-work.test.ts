import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEventSource,
  createSlackSource,
  createWebSource,
} from "@sentry/junior-plugin-api";
import {
  appendAndEnqueueWebMessage,
  buildWebInboundMessage,
  conversationTurnIdForMessage,
  createAndEnqueueConversation,
  createConversationId,
  recordWebConversationActivity,
} from "@/chat/conversations/web-input";
import { createConversationTurnWorker } from "@/chat/task-execution/conversation-turn";
import type { AgentRun } from "@/chat/agent/types";
import { eq } from "drizzle-orm";
import { juniorConversations, juniorDestinations } from "@/db/schema";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { createEventInboundMessage } from "@/chat/events/notification";
import { bindTimerWatchCredentialSubject } from "@/chat/credentials/subject";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";
import { processConversationQueueMessage } from "@/chat/task-execution/vercel-callback";
import {
  getTurnRecord,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import {
  createConversationFixture,
  requireConversationTurn,
} from "../fixtures/conversation";
import { createModelAgentRunnerForRun } from "../fixtures/agent-runner";
import { createModelStream } from "../fixtures/model-stream";

describe("Conversation mailbox Turn work", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it("derives a durable create id and returns the same conversation on retry", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const expectedConversationId = createConversationId({
      actorEmail: actor.email,
      idempotencyKey: "create-1",
    });
    const accepted = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "create-1",
        message: "Start a dashboard turn.",
        visibility: "private",
      },
      { conversationStore, queue, state },
    );
    expect(accepted).toMatchObject({
      conversationId: expectedConversationId,
      status: "accepted",
    });

    const createRetry = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "create-1",
        message: "Start a dashboard turn.",
        visibility: "public",
      },
      { conversationStore, queue, state },
    );
    expect(createRetry).toMatchObject({
      conversationId: accepted.conversationId,
      messageId: accepted.messageId,
      status: "duplicate",
    });
    await expect(
      conversationStore.get({ conversationId: accepted.conversationId }),
    ).resolves.toMatchObject({
      sessionSource: createWebSource(accepted.conversationId, "private"),
      visibility: "private",
    });

    const appendDuplicate = await appendAndEnqueueWebMessage(
      getAppContext(),
      {
        actor,
        conversationId: accepted.conversationId,
        idempotencyKey: "create-1",
        message: "Start a dashboard turn.",
      },
      { conversationStore, queue, state },
    );
    expect(appendDuplicate).toMatchObject({
      conversationId: accepted.conversationId,
      messageId: accepted.messageId,
      status: "duplicate",
    });
  });

  it("runs a public web Message with public Source visibility", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const accepted = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "create-public-1",
        message: "Start a dashboard turn.",
      },
      { conversationStore, queue, state },
    );
    expect(accepted.status).toBe("accepted");
    expect(accepted.conversationId.startsWith("local:web:")).toBe(true);

    await expect(
      conversationStore.get({ conversationId: accepted.conversationId }),
    ).resolves.toMatchObject({
      source: "web",
      sessionSource: createWebSource(accepted.conversationId, "public"),
      visibility: "public",
      destination: {
        platform: "local",
        conversationId: accepted.conversationId,
      },
      actor: {
        email: "alice@example.com",
        fullName: "Alice Example",
      },
    });

    const inbound = buildWebInboundMessage({
      actor,
      conversationId: accepted.conversationId,
      message: "Start a dashboard turn.",
      messageId: accepted.messageId,
    });
    expect(inbound).toMatchObject({
      source: "web",
    });

    const agentRuns: AgentRun[] = [];
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        return createModelStream([
          { type: "text", text: "Stored only in Junior." },
        ]);
      }),
    );
    const run = requireConversationTurn(getAppContext(), worker);

    const background: Promise<unknown>[] = [];
    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
        waitUntil: (task) => {
          background.push(task);
        },
      }),
    ).resolves.toMatchObject({ status: "completed" });

    expect(agentRuns).toHaveLength(1);
    expect(agentRuns[0]).toEqual(
      expect.objectContaining({
        source: createWebSource(accepted.conversationId, "public"),
        actor: expect.objectContaining({ platform: "web" }),
      }),
    );

    // The worker gives title work to `waitUntil`, so the title is stored
    // when that work settles.
    await Promise.all(background);
    await expect(
      conversationStore.get({ conversationId: accepted.conversationId }),
    ).resolves.toMatchObject({ title: expect.stringMatching(/\S/) });

    const history = await getAppContext().stores.events.loadHistory(
      accepted.conversationId,
    );
    const messages = history.filter((event) => event.data.type === "message");
    expect(messages.map((event) => event.data)).toEqual([
      expect.objectContaining({
        role: "user",
        text: "Start a dashboard turn.",
        meta: expect.objectContaining({ source: "web" }),
      }),
      expect.objectContaining({
        role: "assistant",
        text: "Stored only in Junior.",
        meta: expect.objectContaining({ source: "web" }),
      }),
    ]);
    const agentReply = history.findIndex(
      (event) => event.data.type === "assistant_message",
    );
    const deliveredReply = history.findIndex(
      (event) =>
        event.data.type === "message" && event.data.role === "assistant",
    );
    expect(agentReply).toBeGreaterThanOrEqual(0);
    expect(deliveredReply).toBeGreaterThan(agentReply);

    await expect(
      getTurnRecord(
        getAppContext(),
        accepted.conversationId,
        conversationTurnIdForMessage(accepted.messageId),
      ),
    ).resolves.toMatchObject({
      state: "completed",
      surface: "api",
    });

    const turnEvents = (
      await getAppContext().stores.events.loadHistory(accepted.conversationId)
    ).filter(
      (event) =>
        event.data.type === "turn_started" ||
        event.data.type === "turn_completed" ||
        event.data.type === "turn_failed",
    );
    expect(turnEvents).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          surface: "api",
          turnId: conversationTurnIdForMessage(accepted.messageId),
          type: "turn_started",
        }),
      }),
      expect.objectContaining({
        data: expect.objectContaining({
          outcome: "success",
          turnId: conversationTurnIdForMessage(accepted.messageId),
          type: "turn_completed",
        }),
      }),
    ]);
  }, 10_000);

  it("feeds private source visibility into the agent run, also for a root with none", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const accepted = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "create-private-1",
        message: "Start a private dashboard turn.",
        visibility: "private",
      },
      { conversationStore, queue, state },
    );

    await expect(
      conversationStore.get({ conversationId: accepted.conversationId }),
    ).resolves.toMatchObject({
      sessionSource: createWebSource(accepted.conversationId, "private"),
      visibility: "private",
    });

    // A root whose visibility nobody knows runs private. No current web
    // writer leaves one, so the test clears the root and its Destination.
    const unknown = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "create-unknown-1",
        message: "Start a dashboard turn with no stored visibility.",
      },
      { conversationStore, queue, state },
    );
    const [root] = await getAppContext()
      .sql.db()
      .update(juniorConversations)
      .set({ visibility: null })
      .where(eq(juniorConversations.conversationId, unknown.conversationId))
      .returning({ destinationId: juniorConversations.destinationId });
    await getAppContext()
      .sql.db()
      .update(juniorDestinations)
      .set({ visibility: "unknown" })
      .where(eq(juniorDestinations.id, root!.destinationId!));

    const agentRuns: AgentRun[] = [];
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        return createModelStream([
          { type: "text", text: "Private reply stays in Junior." },
        ]);
      }),
    );
    const run = requireConversationTurn(getAppContext(), worker);

    for (const conversationId of [
      accepted.conversationId,
      unknown.conversationId,
    ]) {
      await expect(
        processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
          conversationStore,
          queue,
          run,
        }),
      ).resolves.toMatchObject({ status: "completed" });
      expect(agentRuns.at(-1)?.source).toEqual(
        createWebSource(conversationId, "private"),
      );
    }
  });

  it("reports a lost lease when cancelled input acknowledgement fails", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const accepted = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "cancel-lost-lease-1",
        message: "Cancel before this Turn starts.",
      },
      { conversationStore, queue, state },
    );
    const destination = {
      platform: "local" as const,
      conversationId: accepted.conversationId,
    };
    const inbound = buildWebInboundMessage({
      actor,
      conversationId: accepted.conversationId,
      destination,
      message: "Cancel before this Turn starts.",
      messageId: accepted.messageId,
    });
    const stop = new AbortController();
    stop.abort(new DOMException("Turn cancelled", "AbortError"));
    const agentRuns: AgentRun[] = [];
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        return createModelStream([
          { type: "text", text: "Cancelled Turn must not reach the agent." },
        ]);
      }),
    );
    const run = requireConversationTurn(getAppContext(), worker);

    await expect(
      run({
        attempt: {
          ack: async () => {
            throw new Error("lease lost");
          },
          conversationId: accepted.conversationId,
          destination,
          drain: async () => [],
          isFinalAttempt: false,
          messages: [inbound],
        },
        checkIn: async () => true,
        conversationId: accepted.conversationId,
        destination,
        shouldYield: () => false,
        stopSignal: () => stop.signal,
      }),
    ).resolves.toEqual({ status: "lost_lease" });
    expect(agentRuns).toHaveLength(0);
  });

  it("resumes a paused dashboard Turn before a deferred event, and compacts it after the yield", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const accepted = await createAndEnqueueConversation(
      getAppContext(),
      {
        actor,
        idempotencyKey: "dashboard-before-event",
        message: "Check the current state.",
      },
      { conversationStore, queue, state },
    );
    const dashboardTurnId = conversationTurnIdForMessage(accepted.messageId);
    const resourceMessage = createEventInboundMessage({
      event: {
        eventKey: "checks-failed-after-dashboard-yield",
        eventType: "pull_request.checks.failed",
        identifier: "getsentry/junior#1563",
        namespace: "github",
        occurredAtMs: 2,
        trustedSummary: "Code change checks failed",
      },
      receivedAtMs: 2,
      subscription: {
        conversationId: accepted.conversationId,
        id: "resource-subscription-after-dashboard-yield",
      },
      text: "Code change checks failed",
    });
    const resourceTurnId = conversationTurnIdForMessage(
      resourceMessage.inboundMessageId,
    );
    const agentRuns: AgentRun[] = [];
    // The tool call puts the history over the compaction threshold. The yield
    // check runs first, so the resumed slice compacts it.
    const summary = "<summary>## Goal\n- Check the current state.</summary>";
    const compactions = async () =>
      (
        await getAppContext().stores.events.loadHistory(accepted.conversationId)
      ).filter((event) => event.data.type === "compaction").length;
    let dashboardStarted = false;
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        if (run.turnId === dashboardTurnId && !dashboardStarted) {
          dashboardStarted = true;
          return createModelStream([
            {
              type: "toolCall",
              name: "systemTime",
              arguments: { timezone: "x".repeat(1_600_000) },
            },
            { type: "text", text: summary },
          ]);
        }
        return createModelStream(
          run.turnId === dashboardTurnId
            ? [
                { type: "text", text: summary },
                { type: "text", text: "Dashboard Turn finished." },
              ]
            : [{ type: "text", text: "Event handled." }],
        );
      }),
    );
    const run = requireConversationTurn(getAppContext(), worker);

    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
        softYieldAfterMs: 0,
      }),
    ).resolves.toEqual({ status: "yielded" });
    await expect(compactions()).resolves.toBe(0);
    await expect(
      getTurnRecord(getAppContext(), accepted.conversationId, dashboardTurnId),
    ).resolves.toMatchObject({
      resumeReason: "yield",
      state: "paused",
    });

    await appendAndEnqueueInboundMessage(getAppContext(), {
      conversationStore,
      message: resourceMessage,
      queue,
      state,
    });
    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(agentRuns.map((run) => run.turnId)).toEqual([
      dashboardTurnId,
      dashboardTurnId,
      resourceTurnId,
    ]);
    await expect(compactions()).resolves.toBe(1);
    await expect(
      getTurnRecord(getAppContext(), accepted.conversationId, dashboardTurnId),
    ).resolves.toMatchObject({ state: "completed" });
    await expect(
      getTurnRecord(getAppContext(), accepted.conversationId, resourceTurnId),
    ).resolves.toMatchObject({ state: "completed" });
  }, 10_000);

  it("runs and resumes a event with a local Destination", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const conversationId = createConversationId({
      actorEmail: actor.email,
      idempotencyKey: "event-root-1",
    });
    const destination = await recordWebConversationActivity(getAppContext(), {
      actor,
      conversationId,
      conversationStore,
      nowMs: 1,
    });
    await conversationStore.recordActivity({
      activityAtMs: 1,
      conversationId,
      nowMs: 1,
      title: "Events",
    });
    // The Watch creator's subject must survive the yield.
    const credentialSubject = bindTimerWatchCredentialSubject(getAppContext(), {
      conversationId,
      userId: "U123",
      watchId: "resource-subscription-1",
    });
    const message = createEventInboundMessage({
      event: {
        eventKey: "checks-failed-1",
        eventType: "check_suite.completed",
        identifier: "getsentry/junior#1563",
        namespace: "github",
        occurredAtMs: 2,
        trustedSummary: "Code change checks failed",
      },
      receivedAtMs: 2,
      subscription: {
        conversationId,
        // The Watch, like its subject, must survive the yield.
        creator: { plugin: "github" },
        credentialSubject,
        id: "resource-subscription-1",
      },
      task: { instructions: "Fix the failed checks on the PR." },
      text: "Code change checks failed",
    });
    await appendAndEnqueueInboundMessage(getAppContext(), {
      conversationStore,
      message,
      queue,
      state,
    });

    const messageId = message.inboundMessageId;
    const turnId = conversationTurnIdForMessage(messageId);
    const source = createEventSource({
      eventKey: "checks-failed-1",
      eventType: "check_suite.completed",
      identifier: "getsentry/junior#1563",
      namespace: "github",
    });
    const agentRuns: AgentRun[] = [];
    let firstRun = true;
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        if (firstRun) {
          firstRun = false;
          return createModelStream([
            { type: "toolCall", name: "systemTime", arguments: {} },
            { type: "text", text: "Handled the event." },
          ]);
        }
        return createModelStream([
          {
            type: "toolCall",
            name: "noReply",
            arguments: { note: "Handled the event." },
          },
          // A yield after noReply would resume the Turn and post this.
          { type: "text", text: "Nothing was posted." },
        ]);
      }),
    );
    const run = requireConversationTurn(getAppContext(), worker);

    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        nowMs: () => 10,
        queue,
        run,
        softYieldAfterMs: 0,
      }),
    ).resolves.toEqual({ status: "yielded" });
    await expect(
      getTurnRecord(getAppContext(), conversationId, turnId),
    ).resolves.toMatchObject({
      actor: EVENT_SYSTEM_ACTOR,
      resumeReason: "yield",
      source,
      state: "paused",
    });

    // The step that calls noReply ends the Turn, so it does not yield.
    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        nowMs: () => 20,
        queue,
        run,
        softYieldAfterMs: 0,
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(agentRuns).toHaveLength(2);
    for (const run of agentRuns) {
      expect(run).toEqual(
        expect.objectContaining({
          actor: EVENT_SYSTEM_ACTOR,
          credentialContext: {
            actor: EVENT_SYSTEM_ACTOR,
            subject: credentialSubject,
          },
          destination,
          disabledFeatures: ["interactive-auth"],
          source,
          turnId,
        }),
      );
      expect(run.authorization).toBeUndefined();
      expect(run.instruction.watch).toEqual({
        creator: { plugin: "github" },
        events: [{ instructions: "Fix the failed checks on the PR." }],
      });
    }
    await expect(
      getTurnRecord(getAppContext(), conversationId, turnId),
    ).resolves.toMatchObject({
      actor: EVENT_SYSTEM_ACTOR,
      source,
      state: "completed",
    });
    const root = await conversationStore.get({ conversationId });
    // The event Turn keeps the web root Actor.
    expect(root?.actor).toMatchObject({ email: actor.email });
    const transcript = (
      await getAppContext().stores.events.loadHistory(conversationId)
    ).flatMap((event) =>
      event.data.type === "message"
        ? [
            {
              role: event.data.role,
              source: event.data.meta?.["source"],
              eventType: event.data.meta?.["eventType"],
              trustedSummary: event.data.meta?.["trustedSummary"],
              quiet: event.data.meta?.["quiet"],
              text: event.data.text,
            },
          ]
        : [],
    );
    expect(transcript).toEqual([
      {
        role: "user",
        source: undefined,
        eventType: "check_suite.completed",
        trustedSummary: "Code change checks failed",
        quiet: undefined,
        text: "Code change checks failed",
      },
      // The noReply note stays in agent history only. It is not a Message.
    ]);
  }, 10_000);

  it("delivers a resumed event from the Conversation Location", async () => {
    const { conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const conversationId = "slack:C123";
    const destination = {
      platform: "slack" as const,
      teamId: "T123",
      channelId: "C123",
    };
    await conversationStore.recordActivity({
      conversationId,
      destination,
      nowMs: 1,
      source: "slack",
    });
    const message = createEventInboundMessage({
      event: {
        eventKey: "legacy-review-requested-1",
        eventType: "pull_request.review.requested",
        identifier: "getsentry/junior#1563",
        namespace: "github",
        occurredAtMs: 2,
        trustedSummary: "Code change review requested",
      },
      receivedAtMs: 2,
      subscription: {
        conversationId,
        id: "legacy-resource-subscription-1",
      },
      text: "Code change review requested",
    });
    await appendAndEnqueueInboundMessage(getAppContext(), {
      conversationStore,
      message,
      queue,
      state,
    });

    const turnId = conversationTurnIdForMessage(message.inboundMessageId);
    const source = createEventSource({
      eventKey: "legacy-review-requested-1",
      eventType: "pull_request.review.requested",
      identifier: "getsentry/junior#1563",
      namespace: "github",
    });
    const agentRuns: AgentRun[] = [];
    let firstRun = true;
    const deliverMessage = vi.fn(async () => ({
      providerMessageId: "1712346.0001",
    }));
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        if (firstRun) {
          firstRun = false;
          return createModelStream([
            { type: "toolCall", name: "systemTime", arguments: {} },
            { type: "text", text: "Review request handled." },
          ]);
        }
        return createModelStream([
          { type: "text", text: "Review request handled." },
        ]);
      }),
      deliverMessage,
    );
    const run = requireConversationTurn(getAppContext(), worker);

    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
        softYieldAfterMs: 0,
      }),
    ).resolves.toEqual({ status: "yielded" });
    const pausedTurn = await getTurnRecord(
      getAppContext(),
      conversationId,
      turnId,
    );
    expect(pausedTurn).toMatchObject({
      source,
      state: "paused",
    });
    expect(pausedTurn).not.toHaveProperty("publishExternally");

    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(agentRuns).toHaveLength(2);
    expect(agentRuns[0]).toEqual(
      expect.objectContaining({
        source,
      }),
    );
    expect(agentRuns[1]).toEqual(expect.objectContaining({ source }));
    expect(deliverMessage).toHaveBeenCalledOnce();
  }, 10_000);

  it("keeps dashboard input in Junior without abandoning a Slack auth pause", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(getAppContext());
    const conversationId = "slack:C1200:1712345.1200";
    const slackDestination = {
      platform: "slack" as const,
      teamId: "T1200",
      channelId: "C1200",
    };
    await conversationStore.recordActivity({
      conversationId,
      destination: slackDestination,
      nowMs: 1,
      actor: {
        platform: "slack",
        email: actor.email,
        fullName: actor.fullName,
        slackUserId: "U1200",
        teamId: "T1200",
      },
      source: "slack",
      sessionSource: {
        kind: "slack",
        visibility: "public",
        teamId: "T1200",
        channelId: "C1200",
        threadTs: "1712345.1200",
      },
      visibility: "public",
    });
    const slackAuthTurnId = "turn-slack-auth";
    await saveTurnCheckpoint(getAppContext(), {
      maxSlicesPerTurn: getAppContext().config.bot.maxSlicesPerTurn,
      mode: "paused",
      conversationId,
      turnId: slackAuthTurnId,
      sliceId: 1,
      reason: "auth",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Slack Turn waiting for auth." }],
          timestamp: 1,
        },
      ],
      destination: slackDestination,
      source: createSlackSource({
        channelId: "C1200",
        teamId: "T1200",
        threadTs: "1712345.1200",
        visibility: "public",
      }),
      surface: "slack",
    });

    const accepted = await appendAndEnqueueWebMessage(
      getAppContext(),
      {
        actor,
        conversationId,
        idempotencyKey: "slack-continue-1",
        message: "Continue from the dashboard.",
      },
      { conversationStore, queue, state },
    );
    expect(accepted).toMatchObject({
      conversationId,
      status: "accepted",
    });

    const storedConversation = await conversationStore.get({ conversationId });
    expect(storedConversation).toMatchObject({
      source: "slack",
      destination: slackDestination,
      location: {
        provider: "slack",
        teamId: "T1200",
        channelId: "C1200",
        threadTs: "1712345.1200",
      },
      visibility: "public",
      sessionSource: {
        kind: "slack",
        teamId: "T1200",
        channelId: "C1200",
        threadTs: "1712345.1200",
      },
    });

    const inbound = buildWebInboundMessage({
      actor,
      conversationId,
      destination: slackDestination,
      message: "Continue from the dashboard.",
      messageId: accepted.messageId,
    });
    expect(inbound).toMatchObject({
      destination: slackDestination,
      source: "web",
    });

    const agentRuns: AgentRun[] = [];
    const deliverMessage = vi.fn(async () => ({}));
    const worker = createConversationTurnWorker(
      getAppContext(),
      createModelAgentRunnerForRun(getAppContext(), (run) => {
        agentRuns.push(run);
        return createModelStream([
          { type: "text", text: "Dashboard-only reply." },
        ]);
      }),
      deliverMessage,
    );
    const run = requireConversationTurn(getAppContext(), worker);

    await expect(
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
      }),
    ).resolves.toMatchObject({ status: "completed" });

    expect(agentRuns).toHaveLength(1);
    expect(agentRuns[0]).toEqual(
      expect.objectContaining({
        destination: expect.objectContaining({ platform: "slack" }),
        location: storedConversation?.location,
        source: expect.objectContaining({ kind: "web" }),
      }),
    );
    expect(deliverMessage).not.toHaveBeenCalled();

    const messages = (
      await getAppContext().stores.events.loadMessageHistory(conversationId)
    ).events.filter((event) => event.data.type === "message");
    expect(messages.map((event) => event.data)).toEqual([
      expect.objectContaining({
        role: "user",
        text: "Continue from the dashboard.",
      }),
      expect.objectContaining({
        role: "assistant",
        text: "Dashboard-only reply.",
      }),
    ]);

    await expect(
      getTurnRecord(
        getAppContext(),
        conversationId,
        conversationTurnIdForMessage(accepted.messageId),
      ),
    ).resolves.toMatchObject({
      state: "completed",
      surface: "api",
    });
    await expect(
      getTurnRecord(getAppContext(), conversationId, slackAuthTurnId),
    ).resolves.toMatchObject({
      resumeReason: "auth",
      state: "paused",
      surface: "slack",
    });
  });
});
