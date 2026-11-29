import { getAppContext } from "@/app/context";
import { describe, expect, it, onTestFinished } from "vitest";
import { getSqlExecutor } from "@/chat/db";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { turnToolHooks } from "@/turn-steps/tool-hooks";
import { findTurnRequester } from "@/turn-steps/requester";
import { createTurnToolReview } from "@/turn-steps/tool-review";
import { setModelReplies } from "../fixtures/ai-emulator";
import { DENIED_REASON, mockGuardianModel } from "../fixtures/guardian-model";
import { createAssistantMessage } from "../fixtures/model-stream";
import { ACTOR, createTurnHarness } from "../fixtures/turn-harness";
import { sendTool } from "../fixtures/turn-engine";

// Action review of a core Turn's tool calls, through the host's tool hooks
// and main's Guardian. Only Guardian's model is a fake.

const EMPTY_INPUT = { type: "object", properties: {} } as const;

/**
 * Starts a harness whose steps give the model `send`, which needs review,
 * and `note`, a read-only tool that main's `auto` mode skips. No core Turn
 * tool needs review yet, so they stand in for one. Returns the calls that ran.
 */
async function startHarness() {
  const executed: string[] = [];
  const app = getAppContext();
  const harness = await createTurnHarness({
    tools: async (turn) => ({
      definitions: [
        sendTool(executed),
        { ...sendTool(executed), name: "note" },
      ],
      hooks: turnToolHooks({
        limits: app.config.bot,
        ctx: { executor: getSqlExecutor() },
        turnId: turn.turnId,
        review: await createTurnToolReview(
          { executor: getSqlExecutor(), app },
          turn,
          await findTurnRequester({ executor: getSqlExecutor() }, turn.turnId),
        ),
        tools: new Map<string, AnyToolDefinition>([
          [
            "send",
            {
              description: "Sends a message.",
              inputSchema: EMPTY_INPUT,
              approvalMode: "review",
            },
          ],
          [
            "note",
            {
              description: "Notes.",
              inputSchema: EMPTY_INPUT,
              approvalMode: "auto",
              annotations: { readOnlyHint: true },
            },
          ],
        ]),
        workspace: { writeFiles: async () => {} },
      }),
      close: () => {},
    }),
  });
  onTestFinished(() => harness.close());
  return { harness, executed };
}

/** A model reply that calls `name` once, as `id`. */
function callReply(name: string, id: string) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: {}, id }],
  });
}

describe("core Turn tool review", () => {
  it("runs a call that Guardian allows, and saves its result", async () => {
    const { harness, executed } = await startHarness();
    const guardian = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    const { turnId } = await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual(["call-1"]);
    // The facts that Junior gives Guardian come from the Turn.
    expect(guardian).toEqual([
      expect.objectContaining({
        context: {
          actor: ACTOR,
          conversationId: harness.conversationId,
          credential: { actor: { type: "user", userId: ACTOR.userId } },
          destination: harness.destination,
          source: expect.objectContaining({ kind: "slack" }),
          userIntent: "Send it.",
        },
      }),
    ]);
    expect(await harness.history()).toContainEqual(
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-1",
        isError: false,
        content: [{ type: "text", text: "sent" }],
      }),
    );
  });

  it("does not run a denied call, tells the model why, and records the decision", async () => {
    const { harness, executed } = await startHarness();
    mockGuardianModel(["deny"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "I can't." }),
    ]);
    const { turnId } = await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual([]);
    expect(await harness.history()).toContainEqual(
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-1",
        isError: true,
        content: [
          {
            type: "text",
            text: expect.stringMatching(
              new RegExp(
                `^This action was rejected due to unacceptable risk\\.\\n[^]*\\nReason: ${DENIED_REASON.replace(".", "\\.")}$`,
              ),
            ),
          },
        ],
      }),
    );
    expect(
      (await harness.events())
        .map((event) => event.data)
        .filter((data) => data.type === "guardian_action_reviewed"),
    ).toEqual([
      expect.objectContaining({
        turnId,
        toolCallId: "call-1",
        toolName: "send",
        decision: "deny",
        rule: "data_exposure",
        reason: DENIED_REASON,
      }),
    ]);
  });

  it("shows Guardian a rejection that an earlier step of the Turn saved", async () => {
    const { harness, executed } = await startHarness();
    const guardian = mockGuardianModel(["deny", "allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      callReply("send", "call-2"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    expect(executed).toEqual(["call-2"]);
    expect(guardian).toEqual([
      expect.not.objectContaining({ priorRejectedActions: expect.anything() }),
      expect.objectContaining({
        priorRejectedActions: [
          expect.objectContaining({ decision: "deny", reason: DENIED_REASON }),
        ],
      }),
    ]);
  });

  it("fails the Turn with no retry when review cannot run", async () => {
    const { harness, executed } = await startHarness();
    mockGuardianModel(["unavailable"]);
    await setModelReplies([callReply("send", "call-1")]);
    const { turnId } = await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "model_execution_failed",
      failureReason: "invalid_request",
      attempts: 1,
    });
    expect(executed).toEqual([]);
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([]);
  });

  it("runs a read-only call with no Guardian review", async () => {
    const { harness, executed } = await startHarness();
    const guardian = mockGuardianModel([]);
    await setModelReplies([
      callReply("note", "call-1"),
      createAssistantMessage({ type: "text", text: "Noted." }),
    ]);
    const { turnId } = await harness.send({ text: "Note it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual(["call-1"]);
    expect(guardian).toEqual([]);
  });
});
