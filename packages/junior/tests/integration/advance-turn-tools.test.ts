import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ToolDefinition } from "@/core/tool";
import type { TestToolsBuilder } from "../fixtures/turn-engine";
import { stopTurns } from "@/core/turn/schedule";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { juniorThreads } from "@/db/schema";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  sendCallReply,
  sendTool,
  storedReply,
  MOVE_EVERY_INPUT,
} from "../fixtures/turn-engine";
import {
  createTurnHarness,
  hostTurnTools,
  ONE_STEP_LEASE_MS,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

let harness: TurnHarness;

afterEach(() => {
  vi.restoreAllMocks();
});

async function detailVersion() {
  const [row] = await harness.engineCtx.executor
    .db()
    .select({ detailVersion: juniorThreads.detailVersion })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, harness.threadId));
  return row!.detailVersion;
}

function pendingWakes() {
  return harness.queue.pending(TURN_WAKE_TOPIC).length;
}

describe("advanceTurn with tools", () => {
  async function startHarness(
    tools: ToolDefinition[] | TestToolsBuilder,
    leaseMs?: number,
  ) {
    const started = await createTurnHarness(testApp(), {
      tools,
      leaseMs,
    });
    onTestFinished(() => started.close());
    harness = started;
    return started;
  }

  it("runs the host's systemTime tool for the model", async () => {
    await startHarness(hostTurnTools(testApp()));
    const call = createAssistantMessage({
      type: "toolCalls",
      calls: [
        { name: "systemTime", arguments: { timezone: "UTC" }, id: "call-1" },
      ],
    });
    const reply = createAssistantMessage({ type: "text", text: "It is noon." });
    await setModelReplies([call, reply]);
    const { turnId: timeTurnId } = await harness.send({
      text: "What time is it?",
    });

    await harness.runUntilIdle();

    await expect(harness.turn(timeTurnId)).resolves.toMatchObject({
      state: "completed",
    });
    const history = await harness.history();
    expect(history).toContainEqual(
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "systemTime",
        isError: false,
        details: expect.objectContaining({
          timezone: "UTC",
          iso_utc: expect.any(String),
        }),
      }),
    );
    expect(history.at(-1)).toEqual(storedReply(reply));
  });

  it("runs every step of a Turn in one wake, and sends no wake between them", async () => {
    const executed: string[] = [];
    await startHarness([sendTool(executed)]);
    const call = sendCallReply();
    const done = createAssistantMessage({ type: "text", text: "Sent." });
    await setModelReplies([call, done]);
    const { turnId: toolTurnId } = await harness.send({ text: "Send it." });

    await harness.runWake();

    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "completed",
      stepSeq: 3,
    });
    expect(executed).toEqual(["call-1"]);
    await expect(harness.history()).resolves.toEqual([
      turnContext(),
      personText("Send it."),
      storedReply(call),
      expect.objectContaining({ role: "toolResult", isError: false }),
      storedReply(done),
    ]);
    expect(harness.queue.delivered(TURN_WAKE_TOPIC)).toHaveLength(1);
    expect(pendingWakes()).toBe(0);
  });

  it("yields when too little time is left for another step, and the next wake runs it", async () => {
    const executed: string[] = [];
    await startHarness([sendTool(executed)], ONE_STEP_LEASE_MS);
    const call = sendCallReply();
    const done = createAssistantMessage({ type: "text", text: "Sent." });
    await setModelReplies([call, done]);
    const { turnId: toolTurnId } = await harness.send({ text: "Send it." });

    await harness.runWake();

    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "queued",
      stepSeq: 1,
      attempts: 0,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    await expect(harness.history()).resolves.toEqual([
      turnContext(),
      personText("Send it."),
      storedReply(call),
    ]);
    expect(executed).toEqual([]);
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ idempotencyKey: `yield:${toolTurnId}:1` }),
    ]);

    await harness.runUntilIdle();

    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "completed",
      stepSeq: 3,
    });
    expect(executed).toEqual(["call-1"]);
  });

  it("stops a tool that respects the signal when the Turn is cancelled", async () => {
    let cancelledTurnId = "";
    const send: ToolDefinition = {
      ...sendTool([]),
      execute: async (_args, { signal }) => {
        await stopTurns(harness.engineCtx, harness.threadId, MOVE_EVERY_INPUT);
        await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
        return { content: [{ type: "text", text: "sent" }] };
      },
    };
    await startHarness([send], ONE_STEP_LEASE_MS);
    const reply = sendCallReply();
    await setModelReplies([reply]);
    ({ turnId: cancelledTurnId } = await harness.send({
      text: "How many Turns?",
    }));
    await harness.runWake();

    await harness.runWake();

    await expect(harness.turn(cancelledTurnId)).resolves.toMatchObject({
      state: "cancelled",
      stepSeq: 1,
    });
    await expect(harness.history()).resolves.toEqual([
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
    ]);
    await harness.runUntilIdle();
    expect(pendingWakes()).toBe(0);
  });

  it("keeps an image that a tool returns in the history of the next step", async () => {
    const image = {
      type: "image" as const,
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      mimeType: "image/png",
    };
    await startHarness(
      [
        {
          name: "look",
          description: "Shows an image.",
          parameters: { type: "object", properties: {} },
          replay: "safe",
          execute: () => Promise.resolve({ content: [image] }),
        },
      ],
      ONE_STEP_LEASE_MS,
    );
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [{ name: "look", arguments: {}, id: "call-1" }],
      }),
      createAssistantMessage({ type: "text", text: "A dot." }),
    ]);
    await harness.send({ text: "What is in the image?" });

    await harness.runUntilIdle();

    expect(await harness.history()).toContainEqual(
      expect.objectContaining({ role: "toolResult", content: [image] }),
    );
    const calls = await modelCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.messages.flatMap(({ parts }) => parts)).toContainEqual(
      expect.objectContaining({ type: "file", mediaType: "image/png" }),
    );
  });

  it("runs the next step on a redelivery when the yield's send fails", async () => {
    const executed: string[] = [];
    await startHarness([sendTool(executed)], ONE_STEP_LEASE_MS);
    const reply = sendCallReply();
    const done = createAssistantMessage({ type: "text", text: "Sent." });
    await setModelReplies([reply, done]);
    const { turnId: toolTurnId } = await harness.send({
      text: "How many Turns?",
    });
    vi.spyOn(harness.queue, "send").mockRejectedValueOnce(
      new Error("The queue is unreachable"),
    );

    await harness.runWake();

    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "queued",
      stepSeq: 1,
      attempts: 0,
      leaseOwner: null,
    });
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ deliveryCount: 1 }),
    ]);

    await harness.runWake();

    expect(executed).toEqual(["call-1"]);
    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "queued",
      stepSeq: 2,
    });

    await harness.runWake();

    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "completed",
      stepSeq: 3,
    });
    await expect(harness.history()).resolves.toEqual([
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
      expect.objectContaining({ role: "toolResult", isError: false }),
      storedReply(done),
    ]);
    expect(harness.queue.delivered(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ deliveryCount: 2 }),
      expect.objectContaining({ deliveryCount: 1 }),
    ]);
    expect(pendingWakes()).toBe(1);
  });

  it("writes main's visible message for an input that arrives in a running Turn", async () => {
    await startHarness([sendTool([])], ONE_STEP_LEASE_MS);
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    const { turnId: toolTurnId } = await harness.send({
      text: "How many Turns?",
    });
    await harness.runWake();
    const { inputId } = await harness.send({ text: "Also send it to Sam." });

    await harness.runWake();
    await harness.runWake();

    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "completed",
    });
    const events = await harness.events();
    const keys = events.map((event) => event.idempotencyKey);
    expect(keys.indexOf(`message:inbox:${inputId}`)).toBeGreaterThan(-1);
    expect(keys.indexOf(`message:inbox:${inputId}`)).toBeLessThan(
      keys.indexOf(`inbox:${inputId}`),
    );
    expect(
      events.filter((event) => event.data.type === "turn_started"),
    ).toHaveLength(1);
  });

  it("bumps main's detail_version after a step that reads no inputs", async () => {
    await startHarness([sendTool([])], ONE_STEP_LEASE_MS);
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    await harness.send({ text: "Send it." });
    await harness.runWake();
    const before = await detailVersion();

    await harness.runWake();

    await expect(harness.history()).resolves.toContainEqual(
      expect.objectContaining({ role: "toolResult" }),
    );
    expect(await detailVersion()).toBeGreaterThan(before);
  });
});
