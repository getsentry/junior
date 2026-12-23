import { staticToolDefinitions } from "@/app/tool-support/registry";
import { randomUUID } from "node:crypto";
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
import { stopThreadTurnResponseSchema } from "@/api/schema";
import { webActorFromUser } from "@/chat/actor";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/actions/web-input";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { stopThreadTree } from "@/threads/actions/session-stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import type { ToolDefinition } from "@/core/tool";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { createEngineContext } from "@/turn-steps/engine-context";
import { turnWakeConsumer } from "@/turn-steps/consumer";
import { projectThreadMessages } from "@/threads/message-projection";
import { createEventInboundMessage } from "@/chat/events/delivery/notification";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { appendAndEnqueueInboundMessage } from "@/turn-inputs/inbound-append";
import {
  createThreadFixture,
  stoppedThreadMessageTexts,
} from "../../../fixtures/thread";
import { patchConfig } from "../../../fixtures/config";
import { fakeModelClient } from "../../../fixtures/model-stream";
import { staticTools, withStepClient } from "../../../fixtures/turn-engine";
import { signedInViewer } from "../../../fixtures/user";
import { stopRequest } from "../../../fixtures/thread-stop";
import { coreTurnInbox } from "@/turn-inputs/ingress";
import { useAppContext } from "../../../fixtures/app-context";
import { spawnInput } from "../../../fixtures/child-agents";
import { createRecordingDelivery } from "../../../fixtures/recording-delivery";

const testApp = useAppContext();

describe("conversation stop API on the core Turn engine", () => {
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  it("drops an Event sent after a timed stop's cutoff, so the core Turns stay stopped", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, threadStore, state } = await createThreadFixture(configured);
    const created = await createAndEnqueueThread(
      configured,
      {
        actor,
        idempotencyKey: "core-timed-stop",
        message: "Check the deploy.",
      },
      { threadStore, state },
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
        subscription: { threadId: created.threadId, id: "watch-1" },
        text: "The subscribed check failed.",
      }),
    });

    await stopThreadTree(configured, [created.threadId], {
      sentAtOrBeforeMs: stoppedAtMs,
      state,
      stoppedAtMs,
    });

    const turns = await configured.sql
      .db()
      .select({ state: juniorTurns.state })
      .from(juniorTurns)
      .where(eq(juniorTurns.threadId, created.threadId));
    expect(turns.map((turn) => turn.state)).not.toContain("queued");
    await expect(
      getThreadStoppedAtMs(configured, created.threadId),
    ).resolves.toBe(stoppedAtMs);
  });

  it("keeps the Events that a stopped core Conversation holds, also one waiting at the stop, as notes for the next person Turn, and as skipped messages", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createThreadFixture(configured);
    const { actor, threadStore, state } = fixture;
    const send = vi.spyOn(configured.queue, "send");
    onTestFinished(() => send.mockRestore());
    const created = await createAndEnqueueThread(
      configured,
      { actor, idempotencyKey: "core-stop-held", message: "Check the deploy." },
      { threadStore, state },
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
        subscription: { threadId: created.threadId, id: "watch-1" },
        text,
      });
    await appendAndEnqueueInboundMessage(configured, {
      message: event("checks-started-held", "The deploy check started."),
    });
    await stopRequest(configured, created.threadId, actor.email);
    await appendAndEnqueueInboundMessage(configured, {
      message: event("checks-failed-held", "The subscribed check failed."),
    });
    const requests: string[] = [];
    const model = fakeModelClient([{ type: "text", text: "Looking at it." }]);
    const wake = await turnWakeConsumer(createEngineContext(configured), {
      listToolDefinitions: staticToolDefinitions,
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
      stoppedThreadMessageTexts(configured, created.threadId),
    ).resolves.toEqual([
      "Check the deploy.",
      "The deploy check started.",
      "The subscribed check failed.",
    ]);
    const history = await configured.stores.events.loadMessageHistory(
      created.threadId,
    );
    expect(
      projectThreadMessages(history)
        .filter((message) => message.meta?.skippedReason)
        .map((message) => [
          message.meta?.skippedReason,
          message.meta?.eventType,
        ]),
    ).toEqual([
      ["stopped conversation", undefined],
      [expect.any(String), "pull_request.checks.failed"],
      [expect.any(String), "pull_request.checks.failed"],
    ]);
    await expect(
      configured.sql
        .db()
        .select({ id: juniorTurns.id })
        .from(juniorTurns)
        .where(eq(juniorTurns.threadId, created.threadId)),
    ).resolves.toEqual([]);

    await appendAndEnqueueWebMessage(
      configured,
      {
        actor,
        threadId: created.threadId,
        idempotencyKey: "core-stop-held-person",
        message: "What failed?",
      },
      { threadStore, state },
    );
    await runWake();
    expect(requests).toEqual([
      expect.stringMatching(
        /was stopped when this input arrived.*The deploy check started\..*was stopped when this input arrived.*The subscribed check failed\./s,
      ),
    ]);
    expect(requests[0]!.split("The subscribed check failed.")).toHaveLength(2);
    await expect(
      stoppedThreadMessageTexts(configured, created.threadId),
    ).resolves.toEqual([
      "Check the deploy.",
      "The deploy check started.",
      "The subscribed check failed.",
    ]);
  });

  it("returns the viewer's queued text from the core Turns it stops, and a second stop finds no work", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createThreadFixture(configured);
    const { actor, threadStore, state } = fixture;
    const created = await createAndEnqueueThread(
      configured,
      { actor, idempotencyKey: "core-stop-root", message: "Check the deploy." },
      { threadStore, state },
    );
    const otherQueued = await appendAndEnqueueWebMessage(
      configured,
      {
        actor: webActorFromUser(
          await signedInViewer(configured, "bob@example.com"),
        ),
        threadId: created.threadId,
        idempotencyKey: "core-stop-other",
        message: "Bob's queued note.",
      },
      { threadStore, state },
    );
    const stop = async () =>
      stopThreadTurnResponseSchema.parse(
        await (
          await stopRequest(configured, created.threadId, actor.email)
        ).json(),
      );

    await expect(stop()).resolves.toEqual({
      threadId: created.threadId,
      status: "requested",
      stoppedInboundMessageIds: [created.messageId, otherQueued.messageId],
      stoppedMessages: [
        { inboundMessageId: created.messageId, text: "Check the deploy." },
      ],
    });
    await expect(stop()).resolves.toEqual({
      threadId: created.threadId,
      status: "no_work",
      stoppedInboundMessageIds: [],
      stoppedMessages: [],
    });
  });

  it("drops a person's input that waits with no core Turn, and returns its text", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createThreadFixture(configured);
    const { actor, threadStore, state } = fixture;
    const created = await createAndEnqueueThread(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-waiting",
        message: "Check the deploy.",
      },
      { threadStore, state },
    );
    await configured.sql
      .db()
      .update(juniorTurnInbox)
      .set({ turnId: null })
      .where(eq(juniorTurnInbox.threadId, created.threadId));
    await configured.sql
      .db()
      .delete(juniorTurns)
      .where(eq(juniorTurns.threadId, created.threadId));

    const stopped = stopThreadTurnResponseSchema.parse(
      await (
        await stopRequest(configured, created.threadId, actor.email)
      ).json(),
    );

    expect(stopped).toEqual({
      threadId: created.threadId,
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
      .where(eq(juniorTurnInbox.threadId, created.threadId));
    expect(input?.droppedAt).toBeInstanceOf(Date);
  });

  it("ends the stop for a person's input sent after its cutoff, when the stop finds nothing to cancel", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, threadStore, state } = await createThreadFixture(configured);
    const created = await createAndEnqueueThread(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-after-cutoff",
        message: "Check the deploy.",
      },
      { threadStore, state },
    );
    await configured.sql
      .db()
      .update(juniorTurnInbox)
      .set({ turnId: null })
      .where(eq(juniorTurnInbox.threadId, created.threadId));
    await configured.sql
      .db()
      .delete(juniorTurns)
      .where(eq(juniorTurns.threadId, created.threadId));
    const [waiting] = await configured.sql
      .db()
      .select({ sentAt: juniorTurnInbox.sentAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.threadId, created.threadId));
    const cutoffMs = waiting!.sentAt.getTime() - 1_000;

    await expect(
      stopThreadTree(configured, [created.threadId], {
        sentAtOrBeforeMs: cutoffMs,
        stoppedAtMs: cutoffMs,
      }),
    ).resolves.toEqual([{ status: "no_work" }]);

    await expect(
      getThreadStoppedAtMs(configured, created.threadId),
    ).resolves.toBeUndefined();
    const [input] = await configured.sql
      .db()
      .select({ droppedAt: juniorTurnInbox.droppedAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.threadId, created.threadId));
    expect(input?.droppedAt).toBeNull();
  });

  it("reports a core stop as saved once it commits, before it ends the stop for later input", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, threadStore, state } = await createThreadFixture(configured);
    const created = await createAndEnqueueThread(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-saved",
        message: "Check the deploy.",
      },
      { threadStore, state },
    );
    await appendAndEnqueueWebMessage(
      configured,
      {
        actor,
        threadId: created.threadId,
        idempotencyKey: "core-stop-saved-later",
        message: "Also check the logs.",
      },
      { threadStore, state },
    );
    const [first, second] = await configured.sql
      .db()
      .select({ id: juniorTurnInbox.id, sentAt: juniorTurnInbox.sentAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.threadId, created.threadId))
      .orderBy(juniorTurnInbox.createdAt);
    const cutoffMs = first!.sentAt.getTime();
    await configured.sql
      .db()
      .update(juniorTurnInbox)
      .set({ sentAt: new Date(cutoffMs + 1_000) })
      .where(eq(juniorTurnInbox.id, second!.id));
    await expect(
      stopThreadTree(configured, [created.threadId], {
        onStopSaved: () => {
          throw new Error("after save");
        },
        sentAtOrBeforeMs: cutoffMs,
        stoppedAtMs: cutoffMs,
      }),
    ).rejects.toThrow("after save");

    await expect(
      getThreadStoppedAtMs(configured, created.threadId),
    ).resolves.toBe(cutoffMs);
  });

  it("returns only the viewer's queued text from a running core Turn, and keeps the queued messages that it does not return in the transcript", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createThreadFixture(configured);
    const { actor, threadStore, state } = fixture;
    const send = vi.spyOn(configured.queue, "send");
    const created = await createAndEnqueueThread(
      configured,
      {
        actor,
        idempotencyKey: "core-stop-claimed",
        message: "Check the deploy.",
      },
      { threadStore, state },
    );
    const [, wakeMessage] = send.mock.calls.find(
      ([topic]) => topic === TURN_WAKE_TOPIC,
    )!;
    const bob = webActorFromUser(
      await signedInViewer(configured, "bob@example.com"),
    );
    let queued: Awaited<ReturnType<typeof appendAndEnqueueWebMessage>>;
    let otherQueued: Awaited<ReturnType<typeof appendAndEnqueueWebMessage>>;
    let fileQueued: Awaited<ReturnType<typeof appendAndEnqueueWebMessage>>;
    const attachment = {
      id: randomUUID(),
      filename: "canary.png",
      contentType: "image/png",
      bytes: 4,
    };
    let stopped: unknown;
    const model = fakeModelClient([{ type: "text", text: "Too late." }]);
    const wake = await turnWakeConsumer(createEngineContext(configured), {
      listToolDefinitions: staticToolDefinitions,
      app: configured,
      client: () => ({
        complete: async (request, signal) => {
          queued = await appendAndEnqueueWebMessage(
            configured,
            {
              actor,
              threadId: created.threadId,
              idempotencyKey: "core-stop-queued",
              message: "Also check the canary.",
            },
            { threadStore, state },
          );
          otherQueued = await appendAndEnqueueWebMessage(
            configured,
            {
              actor: bob,
              threadId: created.threadId,
              idempotencyKey: "core-stop-other-queued",
              message: "Bob's queued note.",
            },
            { threadStore, state },
          );
          fileQueued = await appendAndEnqueueWebMessage(
            configured,
            {
              actor,
              threadId: created.threadId,
              idempotencyKey: "core-stop-file-queued",
              message: "",
              uploads: [
                {
                  attachment,
                  recorded: false,
                  sha256: "0".repeat(64),
                  storageKey: "uploads/canary.png",
                },
              ],
            },
            {
              attachmentStorage: createMemoryAttachmentStorage(),
              threadStore,
              state,
            },
          );
          stopped = await (
            await stopRequest(configured, created.threadId, actor.email)
          ).json();
          return model.complete(request, signal);
        },
      }),
      bot: configured.config.bot,
      tools: withStepClient(staticTools([])),
      delivery: createRecordingDelivery().delivery,
    });

    await wake.handler(wakeMessage, {
      consumerGroup: "test",
      createdAt: new Date(),
      deliveryCount: 1,
      messageId: "core-stop-claimed-wake",
      topicName: TURN_WAKE_TOPIC,
    });

    expect(
      projectThreadMessages(
        await configured.stores.events.loadMessageHistory(created.threadId),
      ).map((message) => [
        message.text,
        message.author?.email,
        message.meta?.attachments,
      ]),
    ).toEqual([
      ["Check the deploy.", actor.email, undefined],
      ["Bob's queued note.", bob.email, undefined],
      ["", actor.email, [attachment]],
    ]);
    expect(stopThreadTurnResponseSchema.parse(stopped)).toEqual({
      threadId: created.threadId,
      status: "requested",
      stoppedInboundMessageIds: [
        queued!.messageId,
        otherQueued!.messageId,
        fileQueued!.messageId,
      ],
      stoppedMessages: [
        { inboundMessageId: queued!.messageId, text: "Also check the canary." },
      ],
    });
  });

  it("stops a child agent that a stop's tree missed, also when its wake then throws", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const fixture = await createThreadFixture(configured);
    const { actor, threadStore, state } = fixture;
    const send = vi.spyOn(configured.queue, "send");
    onTestFinished(() => send.mockRestore());
    const created = await createAndEnqueueThread(
      configured,
      {
        actor,
        idempotencyKey: "core-late-spawn",
        message: "Start a long Turn.",
      },
      { threadStore, state },
    );
    const [input] = await configured.sql
      .db()
      .select({ sentAt: juniorTurnInbox.sentAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.threadId, created.threadId));
    const stoppedAtMs = input!.sentAt.getTime();
    const createChild = configured.stores.threads.createChild;
    const create = vi
      .spyOn(configured.stores.threads, "createChild")
      .mockImplementation(async (...args) => {
        await stopThreadTree(configured, [created.threadId], {
          state,
          stoppedAtMs,
        });
        return createChild.apply(configured.stores.threads, args);
      });
    onTestFinished(() => create.mockRestore());
    let childId = "";
    const spawnTool = (turnId: string): ToolDefinition => ({
      name: "spawn",
      description: "Spawns a child agent.",
      parameters: { type: "object", properties: {} },
      replay: "never",
      execute: async () => {
        ({ childThreadId: childId } = await spawnChildAgent(
          configured,
          {
            actor: spawnInput.actor,
            idempotencyKey: "core-late-spawn-child",
            input: "Check the deploy.",
            parentThreadId: created.threadId,
            parentToolCallId: "core-late-spawn-child",
            parentTurnId: turnId,
          },
          { threadStore, state, turnInbox: coreTurnInbox(configured) },
        ));
        return { content: [{ type: "text", text: "Spawned." }] };
      },
    });
    const wake = await turnWakeConsumer(createEngineContext(configured), {
      listToolDefinitions: staticToolDefinitions,
      app: configured,
      client: () =>
        fakeModelClient([{ type: "toolCall", name: "spawn", arguments: {} }]),
      bot: configured.config.bot,
      tools: withStepClient(async (turn, ...rest) => ({
        ...(await staticTools([spawnTool(turn.turnId)])(turn, ...rest)),
        close: () => {
          if (childId) throw new Error("close failed");
        },
      })),
      delivery: createRecordingDelivery().delivery,
    });
    const [, message] = send.mock.calls
      .filter(([topic]) => topic === TURN_WAKE_TOPIC)
      .at(-1)!;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const step = wake.handler(message, {
      consumerGroup: "test",
      createdAt: new Date(),
      deliveryCount: 1,
      messageId: "core-late-spawn-wake",
      topicName: TURN_WAKE_TOPIC,
    });

    await expect(step).rejects.toThrow("close failed");
    await expect(getThreadStoppedAtMs(configured, childId)).resolves.toBe(
      stoppedAtMs,
    );
  });
});
