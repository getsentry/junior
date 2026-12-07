import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { stopConversationTurnResponseSchema } from "@/api/schema";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueConversation,
  webActorFromUser,
} from "@/chat/conversations/web-input";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { stopConversationTree } from "@/chat/conversations/session-stop";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import type { ToolDefinition } from "@/core/tool";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { createEngineContext } from "@/turn-steps/engine-context";
import { turnWakeConsumer } from "@/turn-steps/consumer";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { createEventInboundMessage } from "@/chat/events/notification";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";
import {
  createConversationFixture,
  stoppedConversationMessageTexts,
} from "../../../fixtures/conversation";
import { patchConfig } from "../../../fixtures/config";
import { fakeModelClient } from "../../../fixtures/model-stream";
import { staticTools, withStepClient } from "../../../fixtures/turn-engine";
import { signedInViewer } from "../../../fixtures/user";
import { stopRequest } from "../../../fixtures/conversation-stop";
import { useAppContext } from "../../../fixtures/app-context";
import { spawnInput } from "../../../fixtures/child-agents";
import { createRecordingDelivery } from "../../../fixtures/recording-delivery";

const testApp = useAppContext();

describe("conversation stop API on the core Turn engine", () => {
  // Core publishes each Turn message to Vercel Queues. The server keeps them
  // with no consumer, so the Turns stay queued until the stop.
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  it("drops an Event sent after a timed stop's cutoff, so the core Turns stay stopped", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(configured);
    const created = await createAndEnqueueConversation(
      configured,
      {
        actor,
        idempotencyKey: "core-timed-stop",
        message: "Check the deploy.",
      },
      { conversationStore, queue, state },
    );
    const stoppedAtMs = Date.now();
    await appendAndEnqueueInboundMessage(configured, {
      message: createEventInboundMessage({
        event: {
          eventKey: "checks-failed-1",
          eventType: "pull_request.checks.failed",
          identifier: "getsentry/junior#1563",
          namespace: "github",
          occurredAtMs: stoppedAtMs + 1_000,
          trustedSummary: "The subscribed check failed.",
        },
        subscription: { conversationId: created.conversationId, id: "watch-1" },
        text: "The subscribed check failed.",
      }),
      queue,
      state,
    });

    await stopConversationTree(configured, [created.conversationId], {
      queue,
      sentAtOrBeforeMs: stoppedAtMs,
      state,
      stoppedAtMs,
    });

    const turns = await configured.sql
      .db()
      .select({ state: juniorTurns.state })
      .from(juniorTurns)
      .where(eq(juniorTurns.conversationId, created.conversationId));
    expect(turns.map((turn) => turn.state)).not.toContain("queued");
    await expect(
      getConversationStoppedAtMs(configured, created.conversationId),
    ).resolves.toBe(stoppedAtMs);
  });

  it("keeps the Events that a stopped core Conversation holds, also one waiting at the stop, as notes for the next person Turn, and as skipped messages", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createConversationFixture(configured);
    const { actor, conversationStore, queue, state } = fixture;
    // The queue server has no consumer, so the test runs each wake itself
    // with the last message that core sent.
    const send = vi.spyOn(configured.queue, "send");
    onTestFinished(() => send.mockRestore());
    const created = await createAndEnqueueConversation(
      configured,
      { actor, idempotencyKey: "core-stop-held", message: "Check the deploy." },
      { conversationStore, queue, state },
    );
    const event = (eventKey: string, text: string) =>
      createEventInboundMessage({
        event: {
          eventKey,
          eventType: "pull_request.checks.failed",
          identifier: "getsentry/junior#1563",
          namespace: "github",
          occurredAtMs: Date.now(),
          trustedSummary: text,
        },
        subscription: { conversationId: created.conversationId, id: "watch-1" },
        text,
      });
    // This Event waits out its batching window when the stop comes.
    await appendAndEnqueueInboundMessage(configured, {
      message: event("checks-started-held", "The deploy check started."),
      queue,
      state,
    });
    await stopRequest(configured, fixture, created.conversationId, actor.email);
    await appendAndEnqueueInboundMessage(configured, {
      message: event("checks-failed-held", "The subscribed check failed."),
      queue,
      state,
    });
    const requests: string[] = [];
    const model = fakeModelClient([{ type: "text", text: "Looking at it." }]);
    const wake = await turnWakeConsumer(createEngineContext(configured), {
      app: configured,
      client: () => ({
        complete: (request, signal) => {
          requests.push(JSON.stringify(request.context.messages));
          return model.complete(request, signal);
        },
      }),
      bot: configured.config.bot,
      tools: withStepClient(staticTools([])),
      delivery: createRecordingDelivery().delivery,
      compat__mainWorkQueue: createVercelConversationWorkQueue(configured),
    });
    const runWake = async () => {
      const [, message] = send.mock.calls
        .filter(([topic]) => topic === TURN_WAKE_TOPIC)
        .at(-1)!;
      await wake.handler(message, {
        consumerGroup: "test",
        createdAt: new Date(),
        deliveryCount: 1,
        messageId: `core-stop-held-wake-${send.mock.calls.length}`,
        topicName: TURN_WAKE_TOPIC,
      });
    };

    await runWake();
    await expect(
      stoppedConversationMessageTexts(configured, created.conversationId),
    ).resolves.toEqual([
      "The deploy check started.",
      "The subscribed check failed.",
    ]);
    // Main's readers tell them from person messages by the Event fields. The
    // first message, which no Turn ran before the stop, ends cancelled.
    const history = await configured.stores.events.loadMessageHistory(
      created.conversationId,
    );
    expect(
      projectConversationMessages(history)
        .filter((message) => message.meta?.skippedReason)
        .map((message) => [
          message.meta?.skippedReason,
          message.meta?.eventType,
        ]),
    ).toEqual([
      ["turn cancelled", undefined],
      [expect.any(String), "pull_request.checks.failed"],
      [expect.any(String), "pull_request.checks.failed"],
    ]);
    await expect(
      configured.sql
        .db()
        .select({ id: juniorTurns.id })
        .from(juniorTurns)
        .where(eq(juniorTurns.conversationId, created.conversationId)),
    ).resolves.toEqual([]);

    await appendAndEnqueueWebMessage(
      configured,
      {
        actor,
        conversationId: created.conversationId,
        idempotencyKey: "core-stop-held-person",
        message: "What failed?",
      },
      { conversationStore, queue, state },
    );
    await runWake();
    expect(requests).toEqual([
      expect.stringMatching(
        /was stopped when this input arrived.*The deploy check started\..*was stopped when this input arrived.*The subscribed check failed\./s,
      ),
    ]);
    // Only the notes show them, not the skipped messages too.
    expect(requests[0]!.split("The subscribed check failed.")).toHaveLength(2);
    await expect(
      stoppedConversationMessageTexts(configured, created.conversationId),
    ).resolves.toEqual([
      "The deploy check started.",
      "The subscribed check failed.",
    ]);
  });

  it("returns the viewer's queued text from the core Turns it stops, and a second stop finds no work", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createConversationFixture(configured);
    const { actor, conversationStore, queue, state } = fixture;
    const created = await createAndEnqueueConversation(
      configured,
      { actor, idempotencyKey: "core-stop-root", message: "Check the deploy." },
      { conversationStore, queue, state },
    );
    const otherQueued = await appendAndEnqueueWebMessage(
      configured,
      {
        actor: webActorFromUser(
          await signedInViewer(configured, "bob@example.com"),
        ),
        conversationId: created.conversationId,
        idempotencyKey: "core-stop-other",
        message: "Bob's queued note.",
      },
      { conversationStore, queue, state },
    );
    const stop = async () =>
      stopConversationTurnResponseSchema.parse(
        await (
          await stopRequest(
            configured,
            fixture,
            created.conversationId,
            actor.email,
          )
        ).json(),
      );

    await expect(stop()).resolves.toEqual({
      conversationId: created.conversationId,
      status: "requested",
      stoppedInboundMessageIds: [created.messageId, otherQueued.messageId],
      stoppedMessages: [
        { inboundMessageId: created.messageId, text: "Check the deploy." },
      ],
    });
    await expect(stop()).resolves.toEqual({
      conversationId: created.conversationId,
      status: "no_work",
      stoppedInboundMessageIds: [],
      stoppedMessages: [],
    });
  });

  it("drops a person's input that waits with no core Turn, and returns its text", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createConversationFixture(configured);
    const { actor, conversationStore, queue, state } = fixture;
    const created = await createAndEnqueueConversation(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-waiting",
        message: "Check the deploy.",
      },
      { conversationStore, queue, state },
    );
    // The input waits for placement with no Turn, as a returned input does.
    await configured.sql
      .db()
      .update(juniorTurnInbox)
      .set({ turnId: null })
      .where(eq(juniorTurnInbox.conversationId, created.conversationId));
    await configured.sql
      .db()
      .delete(juniorTurns)
      .where(eq(juniorTurns.conversationId, created.conversationId));

    const stopped = stopConversationTurnResponseSchema.parse(
      await (
        await stopRequest(
          configured,
          fixture,
          created.conversationId,
          actor.email,
        )
      ).json(),
    );

    expect(stopped).toEqual({
      conversationId: created.conversationId,
      status: "requested",
      stoppedInboundMessageIds: [created.messageId],
      stoppedMessages: [
        { inboundMessageId: created.messageId, text: "Check the deploy." },
      ],
    });
    const [input] = await configured.sql
      .db()
      .select({ droppedAt: juniorTurnInbox.droppedAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, created.conversationId));
    expect(input?.droppedAt).toBeInstanceOf(Date);
  });

  it("ends the stop for a person's input sent after its cutoff, when the stop finds nothing to cancel", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(configured);
    const created = await createAndEnqueueConversation(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-after-cutoff",
        message: "Check the deploy.",
      },
      { conversationStore, queue, state },
    );
    // The input waits for placement with no Turn, as a returned input does.
    await configured.sql
      .db()
      .update(juniorTurnInbox)
      .set({ turnId: null })
      .where(eq(juniorTurnInbox.conversationId, created.conversationId));
    await configured.sql
      .db()
      .delete(juniorTurns)
      .where(eq(juniorTurns.conversationId, created.conversationId));
    const [waiting] = await configured.sql
      .db()
      .select({ sentAt: juniorTurnInbox.sentAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, created.conversationId));
    const cutoffMs = waiting!.sentAt.getTime() - 1_000;

    await expect(
      stopConversationTree(configured, [created.conversationId], {
        sentAtOrBeforeMs: cutoffMs,
        stoppedAtMs: cutoffMs,
      }),
    ).resolves.toEqual([{ status: "no_work" }]);

    await expect(
      getConversationStoppedAtMs(configured, created.conversationId),
    ).resolves.toBeUndefined();
    const [input] = await configured.sql
      .db()
      .select({ droppedAt: juniorTurnInbox.droppedAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, created.conversationId));
    expect(input?.droppedAt).toBeNull();
  });

  it("reports a core stop as saved once it commits, before it ends the stop for later input", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(configured);
    const created = await createAndEnqueueConversation(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-saved",
        message: "Check the deploy.",
      },
      { conversationStore, queue, state },
    );
    await appendAndEnqueueWebMessage(
      configured,
      {
        actor,
        conversationId: created.conversationId,
        idempotencyKey: "core-stop-saved-later",
        message: "Also check the logs.",
      },
      { conversationStore, queue, state },
    );
    const [first, second] = await configured.sql
      .db()
      .select({ id: juniorTurnInbox.id, sentAt: juniorTurnInbox.sentAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, created.conversationId))
      .orderBy(juniorTurnInbox.createdAt);
    const cutoffMs = first!.sentAt.getTime();
    // The second input is sent after the cutoff, so the stop returns it.
    await configured.sql
      .db()
      .update(juniorTurnInbox)
      .set({ sentAt: new Date(cutoffMs + 1_000) })
      .where(eq(juniorTurnInbox.id, second!.id));
    // The save comes before the resume, so a failed resume cannot release
    // the stop's claim, and a retry does not apply the cutoff again. A save
    // callback that throws shows the order: the stop stays.
    await expect(
      stopConversationTree(configured, [created.conversationId], {
        onStopSaved: () => {
          throw new Error("after save");
        },
        sentAtOrBeforeMs: cutoffMs,
        stoppedAtMs: cutoffMs,
      }),
    ).rejects.toThrow("after save");

    await expect(
      getConversationStoppedAtMs(configured, created.conversationId),
    ).resolves.toBe(cutoffMs);
  });

  it("does not return the input that the running core Turn already shows in the transcript", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createConversationFixture(configured);
    const { actor, conversationStore, queue, state } = fixture;
    // The queue server has no consumer, so the test runs the wake itself
    // with the message that core sent.
    const send = vi.spyOn(configured.queue, "send");
    const created = await createAndEnqueueConversation(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-claimed",
        message: "Check the deploy.",
      },
      { conversationStore, queue, state },
    );
    const [, wakeMessage] = send.mock.calls.find(
      ([topic]) => topic === TURN_WAKE_TOPIC,
    )!;
    let queued: Awaited<ReturnType<typeof appendAndEnqueueWebMessage>>;
    let stopped: unknown;
    const model = fakeModelClient([{ type: "text", text: "Too late." }]);
    const wake = await turnWakeConsumer(createEngineContext(configured), {
      app: configured,
      client: () => ({
        // The step has claimed its input and shown it when the model runs.
        complete: async (request, signal) => {
          queued = await appendAndEnqueueWebMessage(
            configured,
            {
              actor,
              conversationId: created.conversationId,
              idempotencyKey: "core-stop-queued",
              message: "Also check the canary.",
            },
            { conversationStore, queue, state },
          );
          stopped = await (
            await stopRequest(
              configured,
              fixture,
              created.conversationId,
              actor.email,
            )
          ).json();
          return model.complete(request, signal);
        },
      }),
      bot: configured.config.bot,
      tools: withStepClient(staticTools([])),
      delivery: createRecordingDelivery().delivery,
      compat__mainWorkQueue: createVercelConversationWorkQueue(configured),
    });

    await wake.handler(wakeMessage, {
      consumerGroup: "test",
      createdAt: new Date(),
      deliveryCount: 1,
      messageId: "core-stop-claimed-wake",
      topicName: TURN_WAKE_TOPIC,
    });

    expect(
      projectConversationMessages(
        await configured.stores.events.loadMessageHistory(
          created.conversationId,
        ),
      ).map((message) => message.text),
    ).toEqual(["Check the deploy."]);
    expect(stopConversationTurnResponseSchema.parse(stopped)).toEqual({
      conversationId: created.conversationId,
      status: "requested",
      stoppedInboundMessageIds: [queued!.messageId],
      stoppedMessages: [
        { inboundMessageId: queued!.messageId, text: "Also check the canary." },
      ],
    });
  });

  // Core-only: a spawn that a stop cancelled is refused, so only an injected
  // stop between the spawn's check and its create, and an injected fault
  // that makes the wake throw, reach this path.
  it("stops a child agent that a stop's tree missed, also when its wake then throws", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createConversationFixture(configured);
    const { actor, conversationStore, queue, state } = fixture;
    const send = vi.spyOn(configured.queue, "send");
    onTestFinished(() => send.mockRestore());
    const created = await createAndEnqueueConversation(
      configured,
      {
        actor,
        idempotencyKey: "core-late-spawn",
        message: "Start a long Turn.",
      },
      { conversationStore, queue, state },
    );
    const [input] = await configured.sql
      .db()
      .select({ sentAt: juniorTurnInbox.sentAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, created.conversationId));
    const stoppedAtMs = input!.sentAt.getTime();
    // A stop that lands after the spawn's stop check and before it creates
    // the child, so the stop's tree misses the child.
    const createChild = configured.stores.conversations.createChild;
    const create = vi
      .spyOn(configured.stores.conversations, "createChild")
      .mockImplementation(async (...args) => {
        await stopConversationTree(configured, [created.conversationId], {
          queue,
          state,
          stoppedAtMs,
        });
        return createChild.apply(configured.stores.conversations, args);
      });
    onTestFinished(() => create.mockRestore());
    let childId = "";
    // The step's tool spawns as `startAgent` does.
    const spawnTool = (turnId: string): ToolDefinition => ({
      name: "spawn",
      description: "Spawns a child agent.",
      parameters: { type: "object", properties: {} },
      replay: "never",
      execute: async () => {
        ({ childConversationId: childId } = await spawnChildAgent(
          configured,
          {
            actor: spawnInput.actor,
            idempotencyKey: "core-late-spawn-child",
            input: "Check the deploy.",
            parentConversationId: created.conversationId,
            parentToolCallId: "core-late-spawn-child",
            parentTurnId: turnId,
          },
          { conversationStore, queue, state },
        ));
        return { content: [{ type: "text", text: "Spawned." }] };
      },
    });
    const wake = await turnWakeConsumer(createEngineContext(configured), {
      app: configured,
      client: () =>
        fakeModelClient([{ type: "toolCall", name: "spawn", arguments: {} }]),
      bot: configured.config.bot,
      // Injected fault: the tools of the step that spawned fail to close,
      // so the wake throws.
      tools: withStepClient(async (turn, ...rest) => ({
        ...(await staticTools([spawnTool(turn.turnId)])(turn, ...rest)),
        close: () => {
          if (childId) throw new Error("close failed");
        },
      })),
      delivery: createRecordingDelivery().delivery,
      compat__mainWorkQueue: createVercelConversationWorkQueue(configured),
    });
    const [, message] = send.mock.calls
      .filter(([topic]) => topic === TURN_WAKE_TOPIC)
      .at(-1)!;
    // The Turn starts after its input's sent time.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const step = wake.handler(message, {
      consumerGroup: "test",
      createdAt: new Date(),
      deliveryCount: 1,
      messageId: "core-late-spawn-wake",
      topicName: TURN_WAKE_TOPIC,
    });

    await expect(step).rejects.toThrow("close failed");
    await expect(getConversationStoppedAtMs(configured, childId)).resolves.toBe(
      stoppedAtMs,
    );
  });
});
