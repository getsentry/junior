import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolDefinition } from "@/core/tool";
import { STEP_DEADLINE_BUFFER_MS } from "@/core/turn/advance";
import { TURN_STEP_TOPIC } from "@/core/turn/topic";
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

// A lease whose step reaches its deadline 300 ms after the invocation starts.
const DEADLINE_LEASE_MS = STEP_DEADLINE_BUFFER_MS + 300;

let engine: TurnEngine;

// An invocation stops its step at its deadline, before the host stops the
// invocation. A tool batch commits what it has; a model request runs again.
describe("advanceTurn at the step deadline", () => {
  beforeEach(async () => {
    engine = await startTurnEngine();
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
    await engine.advance(stepWith([calls], [build, time]));

    await engine.advance({ tools: [build, time] }, DEADLINE_LEASE_MS);

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 2,
      attempts: 0,
    });
    const toolResults = [
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-build",
        isError: true,
        content: [
          {
            type: "text",
            text: expect.stringMatching(
              /^Tool call "build" timed out after \d+ s at the invocation limit; run long work in the background and check it in a later step\.$/,
            ),
          },
        ],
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
    expect(engine.sentStepMessages()).toBe(2);

    await engine.advance(stepWith([reply], [build, time]));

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

  it("queues the Turn again at once when the deadline cuts off a model request, and fails it when every try is cut off", async () => {
    await engine.addTestInput("How many Turns?");
    const cutOff = (): Step => ({
      client: fakeModelClient([
        { type: "text", text: "Too late.", waitFor: "abort" },
      ]),
    });

    await engine.advance(cutOff(), DEADLINE_LEASE_MS);

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 0,
      attempts: 1,
      leaseOwner: null,
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
    expect(
      engine.queue
        .pending(TURN_STEP_TOPIC)
        .map((message) => message.delaySeconds ?? 0),
    ).toEqual([0]);

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await engine.advance(cutOff(), DEADLINE_LEASE_MS);
    }
    await engine.advance(cutOff(), DEADLINE_LEASE_MS);

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      endReason: "attempts_exhausted",
      stepSeq: 0,
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
  });
});
