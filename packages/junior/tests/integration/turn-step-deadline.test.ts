import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolDefinition } from "@/core/tool";
import { STEP_DEADLINE_BUFFER_MS } from "@/core/turn/advance";
import { TIME_LIMIT_FAILURE_REASON } from "@/core/turn/failure";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import {
  MAX_ATTEMPTS,
  sendTool,
  startTurnEngine,
  stepWith,
  storedReply,
  userText,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// A lease whose step reaches its deadline 300 ms after the invocation starts.
const DEADLINE_LEASE_MS = STEP_DEADLINE_BUFFER_MS + 300;

let engine: TurnEngine;

// An invocation stops its step at its deadline, before the host stops the
// invocation. A tool batch commits what it has; a model request runs again.
describe("advanceTurn at the step deadline", () => {
  beforeEach(async () => {
    engine = await startTurnEngine(testApp());
  });

  afterEach(async () => {
    await engine.close();
  });

  it("commits a timeout result for a tool that runs past the deadline, and runs the next step", async () => {
    await engine.addTestInput("Build it, and tell me the time.");
    // The build ignores its signal and never ends.
    const build: ToolDefinition = {
      ...sendTool([]),
      name: "build",
      execute: () => new Promise(() => {}),
    };
    const time: ToolDefinition = {
      ...sendTool([]),
      name: "time",
      execute: () =>
        Promise.resolve({ content: [{ type: "text", text: "It is noon." }] }),
    };
    const calls = createAssistantMessage({
      type: "toolCalls",
      calls: [
        { name: "build", arguments: {}, id: "call-build" },
        { name: "time", arguments: {}, id: "call-time" },
      ],
    });
    const reply = createAssistantMessage({ type: "text", text: "It is noon." });
    await engine.advance(stepWith(testApp(), [calls], [build, time]));

    const timedOut: Record<string, boolean> = {};
    await engine.wake(
      {
        tools: () =>
          Promise.resolve({
            definitions: [build, time],
            onSilentEnd: () => Promise.resolve(undefined),
            waitBeforeRequest: () => Promise.resolve(undefined),
            afterReply: () => Promise.resolve([]),
            hooks: {
              afterCall: ({ call, result, timedOut: didTimeOut }) => {
                timedOut[call.name] = didTimeOut;
                return Promise.resolve({ result });
              },
            },
            close: () => {},
          }),
      },
      DEADLINE_LEASE_MS,
    );

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 2,
      attempts: 0,
    });
    const toolResults = [
      // Core words no timeout; the host's afterCall gets the flag for it.
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-build",
        isError: true,
        content: [],
      }),
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-time",
        isError: false,
        content: [{ type: "text", text: "It is noon." }],
      }),
    ];
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("Build it, and tell me the time."),
      storedReply(calls),
      ...toolResults,
    ]);
    expect(timedOut).toEqual({ build: true, time: false });
    // Too little time is left for the next step, so the wake yields.
    expect(engine.queue.pending(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(/^yield:/),
      }),
    ]);

    await engine.advance(stepWith(testApp(), [reply], [build, time]));

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "completed",
      stepSeq: 3,
    });
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("Build it, and tell me the time."),
      storedReply(calls),
      ...toolResults,
      storedReply(reply),
    ]);
  });

  it("ends the lease of a step when its invocation ends, not a full lease after the claim", async () => {
    await engine.addTestInput("How many Turns?");
    // The invocation ends 10 s after it starts. The engine's lease is longer.
    const invocationMs = STEP_DEADLINE_BUFFER_MS + 10_000;
    const step = stepWith(testApp(), [
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);
    let claimed: Awaited<ReturnType<TurnEngine["readTurn"]>> | undefined;

    await engine.advance(
      {
        ...step,
        client: {
          complete: async (request, signal) => {
            claimed = await engine.readTurn();
            return step.client.complete(request, signal);
          },
        },
      },
      invocationMs,
    );

    // The claim writes both times with the database clock.
    expect(
      claimed!.leaseExpiresAt!.getTime() - claimed!.updatedAt.getTime(),
    ).toBeLessThanOrEqual(invocationMs);
  });

  it("queues the Turn again at once when the deadline cuts off a model request, and fails it when every try is cut off", async () => {
    await engine.addTestInput("How many Turns?");
    const cutOff = (): Step => ({
      client: fakeModelClient([
        { type: "text", text: "Too late.", waitFor: "abort" },
      ]),
    });

    // The host's time limit, not the full lease, cuts off the first try.
    await engine.wake({ ...cutOff(), timeLimitMs: 300 });

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 0,
      attempts: 1,
      leaseOwner: null,
    });
    // The step saved its prompt before the model call.
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
    ]);
    expect(
      engine.queue
        .pending(TURN_WAKE_TOPIC)
        .map((message) => message.delaySeconds ?? 0),
    ).toEqual([0]);

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await engine.advance(cutOff(), DEADLINE_LEASE_MS);
    }

    // The last cut-off try ends the Turn, with the reason for the host.
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      endReason: "attempts_exhausted",
      failureCode: "attempts_exhausted",
      failureReason: TIME_LIMIT_FAILURE_REASON,
      stepSeq: 0,
    });
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
    ]);
  });
  it("keeps the input once when the deadline cuts off the last try during compaction", async () => {
    await engine.addTestInput("How many Turns?");
    // Each try's compaction runs past the deadline, before the step saves
    // its prompt.
    const stalled = (): Step => ({
      ...stepWith(testApp(), []),
      compactHistory: (_turn, _request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    });

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await engine.advance(stalled(), DEADLINE_LEASE_MS);
    }

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      failureCode: "attempts_exhausted",
      failureReason: TIME_LIMIT_FAILURE_REASON,
    });
    // As main, which saves the input before it compacts.
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
    ]);
  });
});
