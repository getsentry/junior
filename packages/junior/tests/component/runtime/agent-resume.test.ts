import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createWebSource } from "@sentry/junior-plugin-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalSource } from "@sentry/junior-plugin-api";
import { createResumeState } from "@/chat/agent/resume";
import { AuthorizationPauseError } from "@/chat/services/auth-pause";
import {
  loadTurnCheckpoint,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import { getTurnRecord } from "@/chat/task-execution/turn-cursor";
import type { PiMessage } from "@/core/model/pi-messages";
import { TurnInputCommitLostError } from "@/chat/runtime/turn";
import { TurnSliceLimitExceededError } from "@/chat/services/turn-limit";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

const originalStateAdapter = process.env["JUNIOR_STATE_ADAPTER"];

function message(text: string): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp: 1,
  };
}

async function resumeState(conversationId: string, turnId: string) {
  const checkpoint = await loadTurnCheckpoint(testApp(), {
    conversationId,
    turnId,
  });
  return {
    boundary: checkpoint.record?.piMessages ?? [],
    resume: createResumeState(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      historySeqs: [],
      destination: { platform: "local", conversationId },
      durability: {},
      recordActiveMcpProviders: async () => undefined,
      runSource: createLocalSource(conversationId),
      conversationId,
      turnId,
      checkpoint,
      startedAtMs: Date.now(),
      surface: "internal",
    }),
  };
}

describe("agent resume", () => {
  beforeEach(async () => {
    process.env["JUNIOR_STATE_ADAPTER"] = "memory";
  });

  afterEach(async () => {
    if (originalStateAdapter === undefined) {
      delete process.env["JUNIOR_STATE_ADAPTER"];
    } else {
      process.env["JUNIOR_STATE_ADAPTER"] = originalStateAdapter;
    }
  });

  it("keeps auth parking failures terminal", async () => {
    const conversationId = "local:test:auth-park-failure";
    const turnId = "turn-auth-park-failure";
    const resume = createResumeState(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      historySeqs: [],
      destination: { platform: "local", conversationId },
      durability: {},
      recordActiveMcpProviders: async () => {
        throw new Error("provider metadata unavailable");
      },
      runSource: createLocalSource(conversationId),
      conversationId,
      turnId,
      checkpoint: await loadTurnCheckpoint(testApp(), {
        conversationId,
        turnId,
      }),
      startedAtMs: Date.now(),
      surface: "internal",
    });

    await expect(
      resume.parkForAuth(
        new AuthorizationPauseError("mcp", "example", "Example", "link_sent"),
      ),
    ).rejects.toEqual(expect.any(Error));
    await expect(
      getTurnRecord(testApp(), conversationId, turnId),
    ).resolves.toBeUndefined();
  });

  it("restores and checkpoints the durable tool-call total", async () => {
    const conversationId = "local:test:tool-call-total";
    const turnId = "turn-tool-call-total";
    const first: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "keep going" }],
      timestamp: 1,
    };
    const second: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "after tools" }],
      timestamp: 2,
    };
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      source: createWebSource(conversationId),
      mode: "paused",
      reason: "yield",
      conversationId,
      turnId,
      sliceId: 1,
      messages: [first],
      cumulativeToolCallCount: 17,
      surface: "internal",
    });
    const { resume } = await resumeState(conversationId, turnId);
    expect(resume.countToolCall()).toBe(18);
    await expect(resume.persistSafeBoundary([first, second])).resolves.toBe(
      true,
    );
    await expect(
      getTurnRecord(testApp(), conversationId, turnId),
    ).resolves.toMatchObject({
      cumulativeToolCallCount: 18,
      state: "running",
    });
  });

  it("restores and checkpoints the turn-limit wrap-up across slices", async () => {
    const conversationId = "local:test:turn-limit-wrap-up";
    const turnId = "turn-limit-wrap-up";
    const first: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "keep going" }],
      timestamp: 1,
    };
    const second: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "after wrap-up" }],
      timestamp: 2,
    };
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      source: createWebSource(conversationId),
      mode: "paused",
      reason: "yield",
      conversationId,
      turnId,
      sliceId: 1,
      messages: [first],
      surface: "internal",
    });
    const sliceTwo = await resumeState(conversationId, turnId);
    expect(sliceTwo.resume.turnLimitWrappedUp).toBe(false);
    sliceTwo.resume.markTurnLimitWrappedUp();
    await expect(
      sliceTwo.resume.persistSafeBoundary([first, second]),
    ).resolves.toBe(true);
    await expect(
      getTurnRecord(testApp(), conversationId, turnId),
    ).resolves.toMatchObject({
      turnLimitWrappedUp: true,
    });

    const sliceThree = await resumeState(conversationId, turnId);
    expect(sliceThree.resume.turnLimitWrappedUp).toBe(true);
  });

  it("saves the prompt flag only with a checkpoint that holds the prompt", async () => {
    const conversationId = "local:test:prompt-saved";
    const turnId = "turn-prompt-saved";
    const earlier = message("earlier");
    const prompt = message("prompt");
    const first = await resumeState(conversationId, turnId);
    // The input checkpoint failed, so the pause saves the earlier boundary.
    first.resume.adoptCommittedBoundary([earlier]);
    first.resume.markPromptAdded(2);
    await first.resume.parkForAuth(
      new AuthorizationPauseError("mcp", "example", "Example", "link_sent"),
    );
    const paused = await getTurnRecord(testApp(), conversationId, turnId);

    const second = await resumeState(conversationId, turnId);
    second.resume.markPromptAdded(2);
    await second.resume.persistSafeBoundary([earlier, prompt]);
    const running = await getTurnRecord(testApp(), conversationId, turnId);

    expect([paused?.promptSaved, running?.promptSaved]).toEqual([
      undefined,
      true,
    ]);
  });

  it("pauses at a history replacement, not at the history before it", async () => {
    const conversationId = "local:test:prompt-replacement";
    const turnId = "turn-prompt-replacement";
    const summary = message("summary of the request");
    const { resume } = await resumeState(conversationId, turnId);
    resume.adoptCommittedBoundary([message("earlier")]);
    resume.markPromptAdded(3);
    resume.adoptReplacement([summary], [1]);
    await resume.parkForAuth(
      new AuthorizationPauseError("mcp", "example", "Example", "link_sent"),
    );

    await expect(
      getTurnRecord(testApp(), conversationId, turnId),
    ).resolves.toMatchObject({
      piMessages: [summary],
      promptSaved: true,
    });
  });

  it("parks at the yield boundary when the hard timeout ends the same step", async () => {
    // JUNIOR-25W: the step commits a steering message and yields. The hard
    // timeout then captures live history, which ends in Pi's aborted reply.
    const conversationId = "local:test:yield-then-timeout";
    const turnId = "turn-yield-then-timeout";
    const prompt = message("check the deploy");
    const steer = message("check staging too");
    const aborted: AssistantMessage = {
      role: "assistant",
      content: [],
      api: "openai-responses",
      provider: "openai",
      model: "test-model",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "aborted",
      timestamp: 2,
    };
    const resume = createResumeState(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      historySeqs: [],
      destination: { platform: "local", conversationId },
      durability: { shouldYield: () => true },
      recordActiveMcpProviders: async () => undefined,
      runSource: createLocalSource(conversationId),
      conversationId,
      turnId,
      checkpoint: await loadTurnCheckpoint(testApp(), {
        conversationId,
        turnId,
      }),
      startedAtMs: Date.now(),
      surface: "internal",
    });
    await resume.persistSafeBoundary([prompt, steer]);
    const yielded = resume.prepareYieldIfDue([prompt]);
    resume.markTimedOut();
    resume.captureResumeSnapshot(resume.getResumeSnapshot([prompt, aborted]));

    await expect(
      resume.translateSuspension({ error: yielded }),
    ).resolves.toMatchObject({ status: "suspended", reason: "yield" });
    await expect(
      loadTurnCheckpoint(testApp(), { conversationId, turnId }),
    ).resolves.toMatchObject({
      resumed: true,
      record: {
        state: "paused",
        resumeReason: "yield",
        piMessages: [prompt, steer],
      },
    });
  });

  it("fails a durable turn when committed history rejects its input checkpoint", async () => {
    const conversationId = "local:test:input-commit-lost";
    const turnId = "turn-input-commit-lost";
    await saveTurnCheckpoint(testApp(), {
      source: createWebSource(conversationId),
      mode: "running",
      conversationId,
      turnId,
      sliceId: 1,
      messages: [message("committed")],
    });
    const resume = createResumeState(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      historySeqs: [],
      destination: { platform: "local", conversationId },
      durability: { onInputCommitted: async () => undefined },
      recordActiveMcpProviders: async () => undefined,
      runSource: createLocalSource(conversationId),
      conversationId,
      turnId,
      checkpoint: await loadTurnCheckpoint(testApp(), {
        conversationId,
        turnId,
      }),
      startedAtMs: Date.now(),
      surface: "internal",
    });

    await expect(
      resume.requireDurableInputCheckpoint([message("branch")]),
    ).rejects.toBeInstanceOf(TurnInputCommitLostError);
  });

  it("preserves the execution-limit error while parking for auth", async () => {
    const conversationId = "local:test:auth-slice-limit";
    const turnId = "turn-auth-slice-limit";
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      source: createWebSource(conversationId),
      mode: "paused",
      reason: "auth",
      conversationId,
      turnId,
      sliceId: testApp().config.bot.maxSlicesPerTurn - 1,
      messages: [message("authorize")],
      surface: "internal",
    });
    const { resume } = await resumeState(conversationId, turnId);

    await expect(
      resume.parkForAuth(
        new AuthorizationPauseError("mcp", "example", "Example", "link_sent"),
      ),
    ).rejects.toBeInstanceOf(TurnSliceLimitExceededError);
    await expect(
      getTurnRecord(testApp(), conversationId, turnId),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: expect.stringContaining("execution limit"),
    });
  });
});
