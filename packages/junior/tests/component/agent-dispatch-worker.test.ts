import { getAppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { disconnectStateAdapter } from "@/chat/state/adapter";
import { recordTurnSummary } from "@/chat/task-execution/turn-cursor";
import type { ConversationWorkerContext } from "@/chat/task-execution/worker";
import { useAppContext } from "../fixtures/app-context";
import { useDatabase } from "../fixtures/sql";

useDatabase();

useAppContext();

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
    await createOrGetDispatch(getAppContext(), {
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

describe("agent dispatch worker contract", () => {
  beforeEach(async () => {
    await disconnectStateAdapter();
  });

  afterEach(async () => {
    await disconnectStateAdapter();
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
    const worker = createAgentDispatchConversationWorker(getAppContext(), {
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
    const worker = createAgentDispatchConversationWorker(getAppContext(), {
      resumeTurn: vi.fn(),
      runTurn,
    });
    const { ack, context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).resolves.toEqual({
      status: "completed",
    });
    expect(ack).toHaveBeenCalledOnce();
    await expect(
      getDispatchRecord(getAppContext(), dispatch.id),
    ).resolves.toMatchObject({
      errorMessage: "Dispatch turn record is missing",
      status: "failed",
    });
  });

  it("blocks a system-credential dispatch that needs a sign-in", async () => {
    const dispatch = await createDispatch("system-credentials-auth");
    const worker = createAgentDispatchConversationWorker(getAppContext(), {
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
      getDispatchRecord(getAppContext(), dispatch.id),
    ).resolves.toMatchObject({
      errorMessage:
        "This run uses system credentials, which have no github access. Switch it to creator credentials and connect a github account.",
      status: "blocked",
    });
  });

  it("retries when the runtime leaves its turn running", async () => {
    const dispatch = await createDispatch("still-running");
    const runTurn = vi.fn(async () => {
      await recordTurnSummary(getAppContext(), {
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
      return undefined;
    });
    const worker = createAgentDispatchConversationWorker(getAppContext(), {
      resumeTurn: vi.fn(),
      runTurn,
    });
    const { ack, context } = createContext(dispatch);

    await expect(worker(context, dispatch.id)).rejects.toThrow(
      "is still running after its attempt",
    );
    expect(ack).not.toHaveBeenCalled();
    await expect(
      getDispatchRecord(getAppContext(), dispatch.id),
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
        await markDispatchAwaitingResume(getAppContext(), dispatch.id);
      } else {
        await markDispatchRunning(getAppContext(), dispatch.id);
      }
      await recordTurnSummary(getAppContext(), {
        actor: dispatch.actor,
        conversationId,
        destination: dispatch.destination,
        destinationVisibility: dispatch.destinationVisibility,
        dispatchId: dispatch.id,
        turnId,
        sliceId: 2,
        source: dispatch.source,
        state: sessionState === "awaiting_resume" ? "paused" : "running",
        surface: "api",
      });
      const runTurn = vi.fn();
      const resumeTurn = vi.fn(async () => {
        await recordTurnSummary(getAppContext(), {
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
      const worker = createAgentDispatchConversationWorker(getAppContext(), {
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
        getDispatchRecord(getAppContext(), dispatch.id),
      ).resolves.toMatchObject({
        status: "completed",
      });
    },
  );

  it("uses a delivery receipt without starting or resuming a turn", async () => {
    const dispatch = await createDispatch("delivery-receipt-fence");
    await recordTurnSummary(getAppContext(), {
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
    const worker = createAgentDispatchConversationWorker(getAppContext(), {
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
      getDispatchRecord(getAppContext(), dispatch.id),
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
          getAppContext(),
          dispatch.id,
          "Authorization required",
        );
      } else if (terminalStatus === "completed") {
        await markDispatchCompleted(
          getAppContext(),
          dispatch.id,
          "1700000000.000010",
        );
      } else {
        await markDispatchFailed(
          getAppContext(),
          dispatch.id,
          "Provider failed",
        );
      }
      const terminalRecord = await getDispatchRecord(
        getAppContext(),
        dispatch.id,
      );

      await markDispatchRunning(getAppContext(), dispatch.id);
      await markDispatchAwaitingResume(getAppContext(), dispatch.id);
      await markDispatchBlocked(
        getAppContext(),
        dispatch.id,
        "Stale blocked projection",
      );
      await markDispatchCompleted(
        getAppContext(),
        dispatch.id,
        "1700000000.000011",
      );
      await markDispatchFailed(
        getAppContext(),
        dispatch.id,
        "Stale failed projection",
      );

      await expect(
        getDispatchRecord(getAppContext(), dispatch.id),
      ).resolves.toEqual(terminalRecord);
    },
  );
});
