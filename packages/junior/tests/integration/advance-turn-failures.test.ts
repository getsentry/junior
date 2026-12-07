import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelRequestError } from "@/core/model/failure";
import { TurnFailedError, type FailureReport } from "@/core/turn/failure";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import {
  CONVERSATION_ID,
  MAX_ATTEMPTS,
  MODEL,
  sendCallReply,
  startTurnEngine,
  stepWith,
  storedReply,
  userText,
  type TurnEngine,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// How a step's failures end or retry the Turn, and what core reports to the
// host for each. step-telemetry.test.ts has the host's names for them.

/** A `captureFailure` that keeps each report and answers with `reference`. */
function recordReports(reference?: string) {
  const reports: FailureReport[] = [];
  return {
    reports,
    captureFailure: (report: FailureReport) => {
      reports.push(report);
      return reference;
    },
  };
}

let engine: TurnEngine;
let turnId: string;

describe("advanceTurn when a step fails", () => {
  beforeEach(async () => {
    engine = await startTurnEngine(testApp());
    ({ turnId } = engine);
  });

  afterEach(async () => {
    await engine.close();
  });

  it("queues the Turn again and sends a wake when a step throws, so the retry runs at once", async () => {
    await engine.addTestInput("How many Turns?");
    const failure = new Error("The model settings could not be read");
    const { reports, captureFailure } = recordReports();

    await engine.advance({
      modelSettings: () => Promise.reject(failure),
      captureFailure,
    });

    expect(reports).toEqual([
      {
        kind: "step_error",
        error: failure,
        turnId,
        elapsedMs: expect.any(Number),
      },
    ]);
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 0,
      attempts: 1,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expect(engine.sentWakes()).toBe(1);
    const reply = sendCallReply();
    const retry = vi.fn(() => Promise.resolve(MODEL));
    await engine.advance({
      ...stepWith(testApp(), [reply]),
      modelSettings: retry,
    });
    expect(retry).toHaveBeenCalledWith(
      expect.objectContaining({ stepSeq: 0, attempts: 2 }),
    );
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 1,
    });
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
      storedReply(reply),
    ]);
  });

  it("fails the Turn when every try of a step throws, and runs it no more", async () => {
    const failure = new Error("The model settings could not be read");
    const modelSettings = vi.fn(() => Promise.reject(failure));
    const { reports, captureFailure } = recordReports("reference-1");
    // Each try but the last queues the Turn again and sends the wake of the
    // next. The last ends the Turn.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await engine.advance({ modelSettings, captureFailure });
    }

    expect(modelSettings).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      endReason: "The model settings could not be read",
      failureCode: "attempts_exhausted",
      failureReason: null,
      failureEventId: "reference-1",
      stepSeq: 0,
      leaseOwner: null,
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
    expect(engine.sentWakes()).toBe(MAX_ATTEMPTS - 1);
    expect(reports.at(-1)).toEqual({
      kind: "attempts_exhausted",
      conversationId: CONVERSATION_ID,
      turnId,
      attempts: MAX_ATTEMPTS,
    });
  });

  it.each([
    { name: "reports one with no reference", eventId: undefined },
    { name: "keeps the reference of one", eventId: "host-reference" },
  ])(
    "fails the Turn on a host's TurnFailedError, and $name",
    async ({ eventId }) => {
      await engine.addTestInput("How many Turns?");
      const failed = new TurnFailedError("The tools could not be built", {
        failureCode: "step_failed",
        ...(eventId ? { eventId } : undefined),
      });
      const { reports, captureFailure } = recordReports("reference-1");

      await engine.advance({
        tools: () => Promise.reject(failed),
        captureFailure,
      });

      expect(reports).toEqual(
        eventId ? [] : [{ kind: "host_failed", error: failed, turnId }],
      );
      await expect(engine.readTurn()).resolves.toMatchObject({
        state: "failed",
        failureEventId: eventId ?? "reference-1",
      });
    },
  );

  it("fails the Turn on a model failure, and stores the reference of its report", async () => {
    await engine.addTestInput("How many Turns?");
    const { reports, captureFailure } = recordReports("reference-1");

    await engine.advance({
      client: fakeModelClient([
        {
          type: "message",
          message: createAssistantMessage({
            type: "error",
            errorMessage: "400 Invalid request",
          }),
        },
      ]),
      captureFailure,
    });

    expect(reports).toEqual([
      {
        kind: "model_failed",
        error: expect.any(ModelRequestError),
        turnId,
        failure: expect.objectContaining({ retryable: false }),
        messages: [
          expect.objectContaining({ role: "assistant", stopReason: "error" }),
        ],
      },
    ]);
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      failureCode: "model_failed",
      failureEventId: "reference-1",
    });
  });

  it("commits a step that succeeds on its last try, and resets the attempts", async () => {
    await engine.addTestInput("How many Turns?");
    const failure = new Error("The model settings could not be read");
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      await engine.advance({ modelSettings: () => Promise.reject(failure) });
    }
    const retryWakes = engine.sentWakes();
    const reply = sendCallReply();
    const last = vi.fn(() => Promise.resolve(MODEL));

    await engine.advance({
      ...stepWith(testApp(), [reply]),
      modelSettings: last,
    });

    expect(last).toHaveBeenCalledWith(
      expect.objectContaining({ attempts: MAX_ATTEMPTS }),
    );
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
      stepSeq: 1,
      attempts: 0,
    });
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
      storedReply(reply),
    ]);
    // The wake's loop runs the next step, so the step sends no wake.
    expect(engine.sentWakes()).toBe(retryWakes);
  });
});
