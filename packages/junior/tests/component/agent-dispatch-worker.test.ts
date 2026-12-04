import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOrGetDispatch,
  getDispatchConversationId,
  getDispatchRecord,
  getDispatchTurnId,
  markDispatchAwaitingResume,
  markDispatchBlocked,
  markDispatchCompleted,
  markDispatchFailed,
  markDispatchRunning,
} from "@/chat/agent-dispatch/store";
import {
  buildAgentDispatchInboundMessage,
  createAgentDispatchConversationWorker,
} from "@/chat/agent-dispatch/work";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import { saveTurnCheckpoint } from "@/chat/task-execution/checkpoint";
import { recordTurnSummary } from "@/chat/task-execution/turn-cursor";
import type { ConversationWorkerContext } from "@/chat/task-execution/worker";
import { useAppContext } from "../fixtures/app-context";
import { useDatabase } from "../fixtures/sql";

useDatabase();

const testApp = useAppContext();

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
});

const destination = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const;

async function createDispatch(idempotencyKey: string) {
  return (
    await createOrGetDispatch(testApp(), {
      nowMs: Date.now(),
      options: {
        destination,
        destinationVisibility: "private",
        idempotencyKey,
        input: "Post the scheduled digest.",
        source: { kind: "scheduled_automation" },
      },
      plugin: "scheduler",
    })
  ).record;
}

function createContext(
  dispatch: Awaited<ReturnType<typeof createDispatch>>,
  overrides: Partial<ConversationWorkerContext> = {},
) {
  const ack = vi.fn(async () => {});
  const message = buildAgentDispatchInboundMessage(dispatch);
  const context: ConversationWorkerContext = {
    attempt: {
      ack,
      conversationId: message.conversationId,
      destination,
      drain: vi.fn(async () => []),
      isFinalAttempt: false,
      messages: [message],
    },
    checkIn: vi.fn(async () => true),
    conversationId: message.conversationId,
    destination,
    shouldYield: () => false,
    ...overrides,
  };
  return { ack, context };
}

/** Save the running checkpoint that a live Turn leaves after its first step. */
async function saveRunningCheckpoint(
  dispatch: Awaited<ReturnType<typeof createDispatch>>,
  sliceId: number,
) {
  await saveTurnCheckpoint(testApp(), {
    actor: dispatch.actor,
    conversationId: getDispatchConversationId(dispatch),
    dispatchId: dispatch.id,
    messages: [
      {
        role: "user",
        content: dispatch.input,
        timestamp: dispatch.createdAtMs,
      },
    ],
    mode: "running",
    sliceId,
    source: dispatch.source,
    turnId: getDispatchTurnId(dispatch.id),
  });
}

describe("agent dispatch worker contract", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      label: "conversation",
      overrides: { conversationId: "agent-dispatch:other" },
    },
    {
      label: "destination",
      overrides: {
        destination: {
          platform: "slack" as const,
          teamId: "T123",
          channelId: "C999",
        },
      },
    },
  ])("rejects a mismatched $label lease", async ({ overrides }) => {
    const dispatch = await createDispatch(
      `authority-${overrides.conversationId ?? "destination"}`,
    );
    const runTurn = vi.fn();
    const worker = createAgentDispatchConversationWorker(testApp(), {
      resumeTurn: vi.fn(),
      runTurn,
    });
    const { context } = createContext(dispatch, overrides);

    await expect(worker(context, dispatch.id)).rejects.toThrow(
      /belongs to|destination does not match/,
    );
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("fails the dispatch when the runtime leaves no turn record", async () => {
    const dispatch = await createDispatch("missing-turn");
    const runTurn = vi.fn(async () => undefined);
    const worker = createAgentDispatchConversationWorker(testApp(), {
      resumeTurn: vi.fn(),
      runTurn,
    });
    const { ack, context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).resolves.toEqual({
      status: "completed",
    });
    expect(ack).toHaveBeenCalledOnce();
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      errorMessage: "Dispatch turn record is missing",
      status: "failed",
    });
  });

  it("blocks a system-credential dispatch that needs a sign-in", async () => {
    const dispatch = await createDispatch("system-credentials-auth");
    const worker = createAgentDispatchConversationWorker(testApp(), {
      resumeTurn: vi.fn(),
      runTurn: vi.fn(async () => {
        throw new AuthorizationFlowDisabledError("plugin", "github");
      }),
    });
    const { ack, context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).resolves.toEqual({
      status: "completed",
    });
    expect(ack).toHaveBeenCalledOnce();
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      errorMessage:
        "This run uses system credentials, which have no github access. Switch it to creator credentials and connect a github account.",
      status: "blocked",
    });
  });

  it("retries when the runtime leaves its turn running", async () => {
    const dispatch = await createDispatch("still-running");
    const runTurn = vi.fn(async () => {
      await saveRunningCheckpoint(dispatch, 1);
      return undefined;
    });
    const worker = createAgentDispatchConversationWorker(testApp(), {
      resumeTurn: vi.fn(),
      runTurn,
    });
    const { ack, context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).rejects.toThrow(
      "is still running after its attempt",
    );
    expect(ack).not.toHaveBeenCalled();
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      status: "running",
    });
  });

  it.each(["awaiting_resume", "running"] as const)(
    "resumes durable %s work instead of starting another turn",
    async (sessionState) => {
      const dispatch = await createDispatch(`resume-${sessionState}`);
      const conversationId = getDispatchConversationId(dispatch);
      const turnId = getDispatchTurnId(dispatch.id);
      if (sessionState === "awaiting_resume") {
        await markDispatchAwaitingResume(testApp(), dispatch.id);
      } else {
        await markDispatchRunning(testApp(), dispatch.id);
      }
      if (sessionState === "awaiting_resume") {
        await recordTurnSummary(testApp(), {
          actor: dispatch.actor,
          conversationId,
          destination: dispatch.destination,
          destinationVisibility: dispatch.destinationVisibility,
          dispatchId: dispatch.id,
          turnId,
          sliceId: 2,
          source: dispatch.source,
          state: "paused",
          surface: "api",
        });
      } else {
        await saveRunningCheckpoint(dispatch, 2);
      }
      const runTurn = vi.fn();
      const resumeTurn = vi.fn(async () => {
        await recordTurnSummary(testApp(), {
          actor: dispatch.actor,
          conversationId,
          destination: dispatch.destination,
          destinationVisibility: dispatch.destinationVisibility,
          dispatchId: dispatch.id,
          dispatchOutcome: "completed",
          turnId,
          sliceId: 2,
          source: dispatch.source,
          state: "completed",
          surface: "api",
        });
      });
      const worker = createAgentDispatchConversationWorker(testApp(), {
        resumeTurn,
        runTurn,
      });
      const { ack, context } = createContext(dispatch);

      await expect(worker(context, dispatch.id)).resolves.toEqual({
        status: "completed",
      });

      expect(runTurn).not.toHaveBeenCalled();
      expect(resumeTurn).toHaveBeenCalledOnce();
      expect(ack).toHaveBeenCalledOnce();
      await expect(
        getDispatchRecord(testApp(), dispatch.id),
      ).resolves.toMatchObject({
        status: "completed",
      });
    },
  );

  it("starts a turn again when its worker died before the first checkpoint", async () => {
    const dispatch = await createDispatch("lost-before-checkpoint");
    await markDispatchRunning(testApp(), dispatch.id);
    // The dead worker's `running` summary landed, but it saved no checkpoint.
    await recordTurnSummary(testApp(), {
      actor: dispatch.actor,
      conversationId: getDispatchConversationId(dispatch),
      destination: dispatch.destination,
      destinationVisibility: dispatch.destinationVisibility,
      dispatchId: dispatch.id,
      turnId: getDispatchTurnId(dispatch.id),
      sliceId: 1,
      source: dispatch.source,
      state: "running",
      surface: "api",
    });
    const runTurn = vi.fn(async () => ({ outcome: "completed" as const }));
    const resumeTurn = vi.fn();
    const worker = createAgentDispatchConversationWorker(testApp(), {
      resumeTurn,
      runTurn,
    });
    const { context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).resolves.toEqual({
      status: "completed",
    });

    expect(resumeTurn).not.toHaveBeenCalled();
    expect(runTurn).toHaveBeenCalledOnce();
  });

  it("uses a delivery receipt without starting or resuming a turn", async () => {
    const dispatch = await createDispatch("delivery-receipt-fence");
    await recordTurnSummary(testApp(), {
      actor: dispatch.actor,
      conversationId: getDispatchConversationId(dispatch),
      destination: dispatch.destination,
      destinationVisibility: dispatch.destinationVisibility,
      dispatchId: dispatch.id,
      resultMessageId: "1700000000.000012",
      turnId: getDispatchTurnId(dispatch.id),
      sliceId: 1,
      source: dispatch.source,
      state: "running",
      surface: "api",
    });
    const runTurn = vi.fn();
    const resumeTurn = vi.fn();
    const worker = createAgentDispatchConversationWorker(testApp(), {
      resumeTurn,
      runTurn,
    });
    const { ack, context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).resolves.toEqual({
      status: "completed",
    });

    expect(runTurn).not.toHaveBeenCalled();
    expect(resumeTurn).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledOnce();
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      resultMessageTs: "1700000000.000012",
      status: "completed",
    });
  });

  it.each(["blocked", "completed", "failed"] as const)(
    "preserves a terminal %s projection against stale transitions",
    async (terminalStatus) => {
      const dispatch = await createDispatch(`terminal-${terminalStatus}`);
      if (terminalStatus === "blocked") {
        await markDispatchBlocked(
          testApp(),
          dispatch.id,
          "Authorization required",
        );
      } else if (terminalStatus === "completed") {
        await markDispatchCompleted(
          testApp(),
          dispatch.id,
          "1700000000.000010",
        );
      } else {
        await markDispatchFailed(testApp(), dispatch.id, "Provider failed");
      }
      const terminalRecord = await getDispatchRecord(testApp(), dispatch.id);

      await markDispatchRunning(testApp(), dispatch.id);
      await markDispatchAwaitingResume(testApp(), dispatch.id);
      await markDispatchBlocked(
        testApp(),
        dispatch.id,
        "Stale blocked projection",
      );
      await markDispatchCompleted(testApp(), dispatch.id, "1700000000.000011");
      await markDispatchFailed(
        testApp(),
        dispatch.id,
        "Stale failed projection",
      );

      await expect(getDispatchRecord(testApp(), dispatch.id)).resolves.toEqual(
        terminalRecord,
      );
    },
  );
});
