import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ToolDefinition } from "@/core/tool";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { findUnreadInputs } from "@/core/turn/inbox";
import { stopTurns } from "@/core/turn/schedule";
import { claimTurn } from "@/core/turn/state";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { juniorConversations } from "@/db/schema";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  sendCallReply,
  sendTool,
  storedReply,
  MOVE_EVERY_INPUT,
} from "../fixtures/turn-engine";
import {
  capabilitySections,
  createTurnHarness,
  hostTurnTools,
  ONE_STEP_LEASE_MS,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// A lease that has expired by the next statement.
const EXPIRED_LEASE_MS = 0;

let harness: TurnHarness;

afterEach(() => {
  vi.restoreAllMocks();
});

/** The `detail_version` of the harness's Conversation. */
async function detailVersion() {
  const [row] = await harness.engineCtx.executor
    .db()
    .select({ detailVersion: juniorConversations.detailVersion })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, harness.conversationId));
  return row!.detailVersion;
}

/** The wakes that wait for a delivery. */
function pendingWakes() {
  return harness.queue.pending(TURN_WAKE_TOPIC).length;
}

// The real path with tools: the host's wake consumer gives the model the
// test's tools, or the host's own. A harness with `ONE_STEP_LEASE_MS` runs
// one step per wake, so a test can act between two steps.
describe("advanceTurn with tools", () => {
  /** Starts this test's harness, whose steps give the model `tools`. */
  async function startHarness(
    tools: ToolDefinition[] | AdvanceTurnOptions["tools"],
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

  it("runs the host's web tools, which refuse a non-public URL and an empty query", async () => {
    await startHarness(hostTurnTools(testApp()));
    const call = createAssistantMessage({
      type: "toolCalls",
      calls: [
        {
          name: "webFetch",
          arguments: { url: "http://localhost:8080/admin" },
          id: "call-1",
        },
        { name: "webSearch", arguments: { query: "" }, id: "call-2" },
      ],
    });
    const reply = createAssistantMessage({ type: "text", text: "No luck." });
    await setModelReplies([call, reply]);
    const { turnId: webTurnId } = await harness.send({ text: "Look it up." });

    await harness.runUntilIdle();

    await expect(harness.turn(webTurnId)).resolves.toMatchObject({
      state: "completed",
    });
    const results = (await harness.history()).filter(
      (message) => message.role === "toolResult",
    );
    expect(results).toMatchObject([
      { toolName: "webFetch", isError: true },
      { toolName: "webSearch", isError: true },
    ]);
    expect(JSON.stringify(results[0]?.content)).toContain(
      "Local/private hostnames are blocked. Use a public URL.",
    );
    expect(JSON.stringify(results[1]?.content)).toContain(
      "Invalid tool arguments: query: Too small: expected string to have >=1 characters",
    );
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
      capabilitySections(),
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
      capabilitySections(),
      turnContext(),
      personText("Send it."),
      storedReply(call),
    ]);
    expect(executed).toEqual([]);
    // The key names the claim of the step that ran.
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
        await stopTurns(
          harness.engineCtx,
          harness.conversationId,
          MOVE_EVERY_INPUT,
        );
        // The tool works until its signal aborts.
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
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
    ]);
    // The stop wakes the Conversation, and that wake finds nothing to run.
    await harness.runUntilIdle();
    expect(pendingWakes()).toBe(0);
  });

  it("keeps an image that a tool returns in the history of the next step", async () => {
    const image = {
      type: "image" as const,
      // A 1x1 PNG.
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

  it("runs a tool that must not run twice on the first attempt of its step", async () => {
    const executed: string[] = [];
    await startHarness([sendTool(executed)], ONE_STEP_LEASE_MS);
    await setModelReplies([sendCallReply()]);
    await harness.send({ text: "How many Turns?" });
    await harness.runWake();

    await harness.runWake();

    expect(executed).toEqual(["call-1"]);
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      expect.objectContaining({ role: "assistant" }),
      expect.objectContaining({
        role: "toolResult",
        isError: false,
        content: [{ type: "text", text: "sent" }],
      }),
    ]);
  });

  it("skips that tool when the step runs again after a lost attempt", async () => {
    const executed: string[] = [];
    await startHarness([sendTool(executed)], ONE_STEP_LEASE_MS);
    await setModelReplies([sendCallReply()]);
    const { turnId: toolTurnId } = await harness.send({
      text: "How many Turns?",
    });
    await harness.runWake();
    // An invocation claims the tool step, then dies before it commits.
    await claimTurn(
      { ...harness.engineCtx, owner: "worker-dead", leaseMs: EXPIRED_LEASE_MS },
      toolTurnId,
    );

    await harness.runWake();

    expect(executed).toEqual([]);
    await expect(harness.turn(toolTurnId)).resolves.toMatchObject({
      state: "queued",
      stepSeq: 2,
      leaseEpoch: 3,
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      expect.objectContaining({ role: "assistant" }),
      expect.objectContaining({ role: "toolResult", isError: true }),
    ]);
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
    // Stands in for the process dying after the commit, before the send.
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
    // The wake failed, so the queue keeps it for a redelivery.
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ deliveryCount: 1 }),
    ]);

    // The queue delivers the same message again.
    await harness.runWake();

    // A first attempt, so the tool that must not run twice runs.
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
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
      expect.objectContaining({ role: "toolResult", isError: false }),
      storedReply(done),
    ]);
    // The input's wake, delivered again, and the tool step's yield. Only the
    // tool step's yield went out.
    expect(harness.queue.delivered(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ deliveryCount: 2 }),
      expect.objectContaining({ deliveryCount: 1 }),
    ]);
    // The last step ended the Turn with no budget left, so it woke the
    // Conversation again to place any input behind the Turn.
    expect(pendingWakes()).toBe(1);
  });

  it("reads no inputs in a tool step", async () => {
    const executed: string[] = [];
    await startHarness([sendTool(executed)], ONE_STEP_LEASE_MS);
    const reply = sendCallReply();
    await setModelReplies([reply]);
    const { turnId: toolTurnId } = await harness.send({
      text: "How many Turns?",
    });
    await harness.runWake();
    const { inputId } = await harness.send({ text: "Also send it to Sam." });

    await harness.runWake();

    expect(executed).toEqual(["call-1"]);
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
      expect.objectContaining({ role: "toolResult" }),
    ]);
    await expect(
      findUnreadInputs(harness.engineCtx, toolTurnId),
    ).resolves.toEqual([expect.objectContaining({ inputId })]);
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
    // Compat: the person's message comes before the step reads the input.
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
    // Compat: the dashboard caches the detail by this version.
    expect(await detailVersion()).toBeGreaterThan(before);
  });
});
