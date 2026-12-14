import { afterEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import * as Sentry from "@/chat/sentry";
import type { ToolDefinition } from "@/core/tool";
import type { TestToolsBuilder } from "../fixtures/turn-engine";
import { TurnFailedError } from "@/core/turn/failure";
import { stopTurns } from "@/core/turn/schedule";
import { claimTurn } from "@/core/turn/state";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import { reportStepFacts } from "@/turn-steps/step-telemetry";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  MOVE_EVERY_INPUT,
  sendCallReply,
  sendTool,
  signInCallReply,
  staticTools,
  waitTool,
} from "../fixtures/turn-engine";
import {
  ACTOR,
  createTurnHarness,
  ONE_STEP_LEASE_MS,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";
import { useLogRecords } from "../fixtures/logging";
import { useSentryCapture } from "../fixtures/sentry";

const testApp = useAppContext();

// Instrumentation: the host gives a core Turn's steps and end main's spans,
// reports, and log context. A tools builder that throws stands in for a host
// failure. Core's reports are in advance-turn-failures.test.ts and
// turn-end-report.test.ts, the host's names in step-telemetry.test.ts.

const { endedSpans, events, spans } = useSentryCapture();
const records = useLogRecords();
let harness: TurnHarness;

afterEach(async () => {
  await harness.close();
});

/** A tools builder that throws each of `failures` once, then gives `tools`. */
function failingTools(
  failures: Error[],
  tools: ToolDefinition[] = [],
): TestToolsBuilder {
  const build = staticTools(tools);
  return (turn, inputs, wake, client, sandboxes) => {
    const failure = failures.shift();
    return failure
      ? Promise.reject(failure)
      : build(turn, inputs, wake, client, sandboxes);
  };
}

function recordsNamed(eventName: string) {
  return records.filter((record) => record.eventName === eventName);
}

// Other reports, such as of the embedding requests, can come in the same step.
function sentryEventsOf(message: string) {
  return events.filter(
    (event) => event.exception?.values?.[0]?.value === message,
  );
}

/** Main's run context on a step's logs, captures and spans. */
function stepContext(conversationId: string, turnId: string) {
  return {
    "gen_ai.conversation.id": conversationId,
    "app.conversation.root_id": conversationId,
    "app.turn.id": turnId,
    "user.id": ACTOR.userId,
    "app.actor.type": "user",
    "gen_ai.agent.name": testApp().config.bot.name,
  };
}

describe("the failure reports of a core Turn's steps", () => {
  it("reports a step's failure through the host, and the step's spans and reports carry its log context", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: failingTools(
        [new Error("The tools could not be built")],
        [sendTool([])],
      ),
    });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const [failed] = recordsNamed("conversation.work.failed");
    expect(failed?.attributes).toMatchObject({
      ...stepContext(harness.conversationId, turnId),
      // Logs, not spans, carry the model and the Slack thread, as on main.
      "gen_ai.request.model": testApp().config.bot.modelId,
      "messaging.destination.name": harness.location.channelId,
      "messaging.message.conversation_id": expect.stringMatching(/^slack:/),
    });
    expect(sentryEventsOf("The tools could not be built")).toEqual([
      expect.objectContaining({
        user: expect.objectContaining({ id: ACTOR.userId }),
        tags: expect.objectContaining({
          "app.actor.type": "user",
          "gen_ai.agent.name": testApp().config.bot.name,
        }),
      }),
    ]);
    expect(spans).toContainEqual(
      expect.objectContaining({
        attributes: expect.objectContaining({
          "sentry.op": "gen_ai.chat",
          ...stepContext(harness.conversationId, turnId),
        }),
      }),
    );
    expect(spans).toContainEqual(
      expect.objectContaining({
        attributes: expect.objectContaining({
          "sentry.op": "gen_ai.execute_tool",
          ...stepContext(harness.conversationId, turnId),
        }),
      }),
    );
  });

  it("reports a model failure with main's diagnostics of the Turn's messages", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: staticTools([sendTool([])]),
    });
    await setModelReplies([
      sendCallReply(),
      { error: { status: 400, message: "Invalid request" } },
    ]);

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "model_failed",
    });
    // The earlier step's call and result count, with the failed reply.
    expect(recordsNamed("agent.turn.provider_error")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          ...stepContext(harness.conversationId, turnId),
          "app.ai.outcome": "provider_error",
          "app.ai.assistant_messages": 2,
          "app.ai.tool_call_count": 1,
          "app.ai.tool_results": 1,
          "app.ai.tool_error_results": 0,
          "app.ai.used_primary_text": false,
          "gen_ai.request.reasoning.level": testApp().config.bot.reasoningLevel,
          "gen_ai.response.finish_reasons": ["error"],
        }),
      }),
    ]);
  });

  it("runs each step in main's agent span, with prompt assembly in its own span", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: staticTools([sendTool([])]),
    });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    const { bot } = testApp().config;
    const op = (span: (typeof spans)[number]) => span.attributes?.["sentry.op"];
    // Each step also writes the Slack status, in its own `http.client` span.
    const childOps = (parent: (typeof spans)[number] | undefined) =>
      spans
        .filter((span) => span.parent_span_id === parent?.span_id)
        .map(op)
        .filter((childOp) => childOp !== "http.client");
    const agents = spans.filter((span) => op(span) === "gen_ai.invoke_agent");
    // A step is one model request or one tool batch: the tool call, the
    // batch that runs it, then the reply.
    expect(
      agents.map((agent) => agent.attributes?.["app.turn.step_seq"]),
    ).toEqual([0, 1, 2]);
    for (const agent of agents) {
      expect(agent).toMatchObject({
        name: `invoke_agent ${bot.name}`,
        attributes: expect.objectContaining({
          ...stepContext(harness.conversationId, turnId),
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.model": bot.modelId,
          "gen_ai.output.type": "text",
          "app.conversation.privacy": "private",
          "app.ai.session.conversation_id": harness.conversationId,
          "app.ai.turn.session_id": turnId,
        }),
      });
      const parent = spans.find(
        (span) => span.span_id === agent.parent_span_id,
      );
      expect(parent && op(parent)).toBe("queue.process");
    }
    const [toolCall, batch, reply] = agents;
    expect(batch?.attributes).toMatchObject({
      "app.tool_batch.count": 1,
      "app.tool_batch.sequential_count": 0,
      "app.tool_batch.sequential_call_count": 0,
      "app.tool_batch.sequential_tool_names": "",
    });
    expect(toolCall?.attributes).not.toHaveProperty("app.tool_batch.count");
    expect(reply?.attributes).not.toHaveProperty("app.tool_batch.count");
    // As main, a step's agent span sums its model requests. A private
    // Conversation records message metadata, never content.
    for (const step of [toolCall, reply]) {
      expect(step?.attributes).toMatchObject({
        "gen_ai.usage.input_tokens": expect.any(Number),
        "gen_ai.usage.output_tokens": expect.any(Number),
        "app.cost.total_usd": expect.any(Number),
        "gen_ai.input.roles": expect.arrayContaining(["system"]),
        "gen_ai.output.message_count": 1,
        "messaging.destination.name": harness.location.channelId,
      });
      expect(step?.attributes).not.toHaveProperty("gen_ai.input.messages");
      expect(step?.attributes).not.toHaveProperty("gen_ai.output.messages");
    }
    expect(toolCall?.attributes).toMatchObject({
      "gen_ai.response.finish_reasons": ["tool_call"],
    });
    expect(batch?.attributes).not.toHaveProperty("gen_ai.usage.input_tokens");
    expect(childOps(toolCall)).toEqual(["agent.step.prepare", "gen_ai.chat"]);
    expect(childOps(batch)).toEqual(["gen_ai.execute_tool"]);
    expect(childOps(reply)).toEqual(
      expect.arrayContaining(["agent.step.prepare", "gen_ai.chat"]),
    );
  });
});

describe("the step facts of a core Turn, in main's names", () => {
  it("counts a sequential batch's calls and sorts its sequential tools on the batch's agent span", async () => {
    const tool = (name: string, sequential: boolean): ToolDefinition =>
      sequential
        ? { ...sendTool([]), name, sequential }
        : { ...sendTool([]), name };
    harness = await createTurnHarness(testApp(), {
      tools: staticTools([
        tool("zeta", true),
        tool("deploy", true),
        tool("send", false),
      ]),
    });
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: ["zeta", "deploy", "send"].map((name) => ({
          name,
          arguments: {},
          id: `call-${name}`,
        })),
      }),
      createAssistantMessage({ type: "text", text: "Deployed." }),
    ]);

    await harness.send({ text: "Deploy it." });
    await harness.runUntilIdle();

    const batch = spans.find(
      (span) =>
        span.attributes?.["sentry.op"] === "gen_ai.invoke_agent" &&
        span.attributes["app.turn.step_seq"] === 1,
    );
    expect(batch?.attributes).toMatchObject({
      "app.tool_batch.count": 1,
      "app.tool_batch.sequential_count": 1,
      "app.tool_batch.sequential_call_count": 3,
      "app.tool_batch.sequential_tool_names": "deploy,zeta",
    });
  });

  it("logs agent.turn.timed_out for a step that the deadline cut off", async () => {
    harness = await createTurnHarness(testApp());
    const { bot } = testApp().config;

    reportStepFacts(
      { kind: "deadline_reached", budgetMs: 290_000, remainingMs: 12 },
      bot,
    );

    expect(recordsNamed("agent.turn.timed_out")).toEqual([
      expect.objectContaining({
        level: "warn",
        attributes: expect.objectContaining({
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.request.model": bot.modelId,
          "gen_ai.request.reasoning.level": bot.reasoningLevel,
          "app.ai.turn_timeout_ms": 290_000,
          "app.ai.turn_deadline_remaining_ms": 12,
        }),
      }),
    ]);
  });
});

/** Each wake's `app.worker.outcome`, in the order the wakes ended. */
function workerOutcomes() {
  return spans
    .filter((span) => span.attributes?.["sentry.op"] === "queue.process")
    .map((span) => span.attributes?.["app.worker.outcome"])
    .filter((outcome) => outcome !== undefined);
}

/** Each wake's `app.worker.outcome` and `app.turn.id`, in end order. */
function wakeAttributes() {
  return spans
    .filter((span) => span.attributes?.["app.worker.outcome"] !== undefined)
    .map((span) => ({
      outcome: span.attributes?.["app.worker.outcome"],
      turnId: span.attributes?.["app.turn.id"],
    }));
}

/** A send tool that runs `interrupt`, then works until its signal aborts. */
function interruptedTool(interrupt: () => Promise<unknown>): ToolDefinition {
  return {
    ...sendTool([]),
    execute: async (_args, { signal }) => {
      await interrupt();
      await new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
      return { content: [{ type: "text", text: "sent" }] };
    },
  };
}

describe("the wake spans of a core Turn", () => {
  it("marks a wake that ends its Turn completed, and a wake that finds no work no_work", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Both done." }),
    ]);
    // Each input sends a wake. The first wake runs both inputs' Turn.
    const first = await harness.append({ text: "Summarize it." });
    await harness.append({ text: "And list the owners." });

    await harness.runUntilIdle();

    // Only a wake that claims a Turn names it.
    expect(wakeAttributes()).toEqual([
      { outcome: "completed", turnId: await harness.inputTurn(first) },
      { outcome: "no_work", turnId: undefined },
    ]);
    // Each of core's queue messages names its engine: the wakes, and the
    // Turn-ended and delivery messages.
    const engines = spans
      .filter((span) => span.attributes?.["sentry.op"] === "queue.process")
      .map((span) => span.attributes?.["app.turn.engine"]);
    expect(engines.length).toBeGreaterThan(1);
    expect(new Set(engines)).toEqual(new Set(["core"]));
  });

  it("marks a wake whose Turn failed failed", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: failingTools([
        new TurnFailedError("The tools could not be built", {
          failureCode: "step_failed",
        }),
      ]),
    });

    await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    expect(workerOutcomes()).toEqual(["failed"]);
  });

  it("marks a wake whose Turn waits waiting", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: staticTools([waitTool("auth:plugin:github")]),
    });
    await setModelReplies([signInCallReply()]);

    await harness.send({ text: "Open the PR." });
    await harness.runUntilIdle();

    expect(workerOutcomes()).toEqual(["waiting"]);
  });

  it.each([
    [
      "stopped",
      "a stop",
      () =>
        stopTurns(harness.engineCtx, harness.conversationId, MOVE_EVERY_INPUT),
    ],
    [
      "lost_lease",
      "a takeover",
      async (turnId: string) => {
        // The invocation's lease expires, so another worker claims the Turn.
        await harness.engineCtx.executor
          .db()
          .update(juniorTurns)
          .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
          .where(eq(juniorTurns.id, turnId));
        return claimTurn({ ...harness.engineCtx, owner: "worker-b" }, turnId);
      },
    ],
  ])(
    "marks a wake %s whose step lost its lease to %s",
    async (outcome, _cause, interrupt) => {
      let turnId = "";
      harness = await createTurnHarness(testApp(), {
        tools: staticTools([interruptedTool(() => interrupt(turnId))]),
      });
      await setModelReplies([sendCallReply()]);
      ({ turnId } = await harness.send({ text: "Send it." }));

      await harness.runWake();

      expect(wakeAttributes()).toEqual([{ outcome, turnId }]);
    },
  );

  it("marks a wake that leaves its Turn for the next wake yielded", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: staticTools([sendTool([])]),
      leaseMs: ONE_STEP_LEASE_MS,
    });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    // The wake that ends the Turn has no budget left to place waiting
    // inputs, so it sends one more wake, which finds none.
    expect(workerOutcomes()).toEqual([
      "yielded",
      "yielded",
      "completed",
      "no_work",
    ]);
  });
});

/** The ended spans of `op`. */
function spansOf(op: string) {
  return endedSpans
    .map((span) => Sentry.spanToJSON(span))
    .filter((span) => span.attributes?.["sentry.op"] === op);
}

describe("the end spans of a core Turn", () => {
  it("gives a Slack Turn one chat.turn and one chat.reply, from its first claim to its end", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: staticTools([sendTool([])]),
    });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    const { turnId } = await harness.send({ text: "Send it." });
    // The input waits in the queue before the first claim.
    await new Promise((resolve) => setTimeout(resolve, 50));

    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    const timing = {
      start_timestamp: turn.startedAt!.getTime() / 1000,
      end_timestamp: turn.endedAt!.getTime() / 1000,
    };
    // Both times come from the database clock.
    expect(
      turn.startedAt!.getTime() - turn.createdAt.getTime(),
    ).toBeGreaterThanOrEqual(50);
    const base = {
      "gen_ai.conversation.id": harness.conversationId,
      "app.conversation.root_id": harness.conversationId,
      "app.turn.id": turnId,
      "app.turn.engine": "core",
    };
    // Main's run context of the requester: the platform, the person and the
    // Slack thread.
    const requester = {
      "app.platform": "slack",
      "user.id": ACTOR.userId,
      "messaging.message.conversation_id": expect.stringMatching(
        new RegExp(`^slack:${harness.location.channelId}:`),
      ),
    };
    expect(spansOf("chat.turn")).toEqual([
      expect.objectContaining({
        ...timing,
        status: "ok",
        attributes: expect.objectContaining({
          ...base,
          ...requester,
          "app.turn.input_count": 1,
        }),
      }),
    ]);
    // The input has no received time, as rows from before ingress stored it.
    expect(spansOf("chat.turn")[0]?.attributes).not.toHaveProperty(
      "app.turn.delivery_lag_ms",
    );
    expect(spansOf("chat.reply")).toEqual([
      expect.objectContaining({
        ...timing,
        status: "ok",
        attributes: expect.objectContaining({
          ...base,
          ...requester,
          "app.run.id": turnId,
          "messaging.destination.name": harness.location.channelId,
          "gen_ai.request.model": testApp().config.bot.modelId,
          "app.ai.outcome": "success",
          "app.ai.assistant_messages": 2,
          "app.ai.tool_call_count": 1,
          "app.ai.tool_results": 1,
          "app.ai.tool_error_results": 0,
          "app.ai.used_primary_text": true,
          "gen_ai.response.finish_reasons": ["stop"],
        }),
      }),
    ]);
  });

  it("marks the end spans of a failed Turn as errors", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: failingTools([
        new TurnFailedError("The tools could not be built", {
          failureCode: "step_failed",
        }),
      ]),
    });

    await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    const failed = {
      status: "error",
      attributes: expect.objectContaining({
        "sentry.status.message": "internal_error",
      }),
    };
    expect(spansOf("chat.turn")).toEqual([expect.objectContaining(failed)]);
    expect(spansOf("chat.reply")).toEqual([
      expect.objectContaining({
        status: "error",
        attributes: expect.objectContaining({
          "sentry.status.message": "internal_error",
          "app.ai.outcome": "execution_failure",
          "app.ai.failure_code": "agent_run_failed",
          "exception.message": "The tools could not be built",
        }),
      }),
    ]);
  });

  it("carries the oldest input's delivery lag on chat.turn, and leaves out a negative one", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Done." }),
      createAssistantMessage({ type: "text", text: "Done again." }),
    ]);
    const db = harness.engineCtx.executor.db();
    /**
     * Sends an input that ingress received `lagMs` after its send. Gives
     * its Turn's wait from that receipt to its start.
     */
    async function sendReceivedAfter(lagMs: number): Promise<number> {
      const sent = await harness.send({ text: "Summarize it." });
      const [row] = await db
        .select({
          sentAt: juniorTurnInbox.sentAt,
          payload: juniorTurnInbox.payload,
        })
        .from(juniorTurnInbox)
        .where(eq(juniorTurnInbox.id, sent.inputId));
      await db
        .update(juniorTurnInbox)
        .set({
          payload: {
            ...row!.payload,
            receivedAtMs: row!.sentAt.getTime() + lagMs,
          },
        })
        .where(eq(juniorTurnInbox.id, sent.inputId));
      await harness.runUntilIdle();
      const [turn] = await db
        .select({ startedAt: juniorTurns.startedAt })
        .from(juniorTurns)
        .where(eq(juniorTurns.id, sent.turnId));
      return turn!.startedAt!.getTime() - (row!.sentAt.getTime() + lagMs);
    }

    await sendReceivedAfter(250);
    // A clock that runs behind gives a negative lag.
    const skewedWaitMs = await sendReceivedAfter(-1_000);

    const [lagged, skewed] = spansOf("chat.turn");
    expect(lagged?.attributes).toMatchObject({
      "app.turn.delivery_lag_ms": 250,
    });
    expect(skewed?.attributes).toBeDefined();
    expect(skewed?.attributes).not.toHaveProperty("app.turn.delivery_lag_ms");
    // Its wait still runs from ingress's receipt to the Turn's start.
    expect(skewed?.attributes?.["app.turn.wait_ms"]).toBe(
      Math.round(skewedWaitMs),
    );
  });

  it("gives a Turn that a local input started no chat.reply", async () => {
    harness = await createTurnHarness(testApp(), {
      conversationId: "local:test:capture",
    });
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);

    await harness.send({
      text: "Summarize it.",
      source: {
        kind: "local",
        visibility: "private",
        conversationId: harness.conversationId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    expect(spansOf("chat.turn")).toHaveLength(1);
    expect(spansOf("chat.reply")).toEqual([]);
  });
});

// Main logs a run's start and end only in development
// (chat/providers/slack/turn.ts:734, :1469, :1653), and its dead letters
// always (chat/task-execution/worker.ts:157).
describe("main's log events of a core Turn", () => {
  const devApp = useAppContext({
    options: { development: { enabled: true } },
  });

  it("logs agent.turn.started at the first claim and agent.turn.completed at the end, in development", async () => {
    harness = await createTurnHarness(devApp(), {
      tools: [sendTool([])],
    });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    // One start for the Turn, not one for each of its two steps. The
    // harness's Slack input has no ts, so its id is its key.
    expect(recordsNamed("agent.turn.started")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "gen_ai.conversation.id": harness.conversationId,
          "app.turn.id": turnId,
          "app.turn.engine": "core",
          "app.message.id": expect.stringMatching(/^slack-event:/),
        }),
      }),
    ]);
    expect(recordsNamed("agent.turn.completed")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "gen_ai.conversation.id": harness.conversationId,
          "app.turn.id": turnId,
          "app.turn.engine": "core",
          "app.ai.outcome": "success",
          "app.ai.tool_call_count": 1,
          "app.ai.tool_error_results": 0,
        }),
      }),
    ]);
    expect(recordsNamed("agent.message.generated")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "app.turn.id": turnId,
          "app.message.kind": "assistant_outbound",
          "app.message.length": "Sent.".length,
          "app.ai.outcome": "success",
          "app.ai.assistant_messages": 2,
        }),
      }),
    ]);
    expect(recordsNamed("agent.turn.failed")).toEqual([]);
  });

  it("logs agent.turn.failed for a Turn that failed, in development", async () => {
    harness = await createTurnHarness(devApp(), {
      tools: failingTools([
        new TurnFailedError("The tools could not be built", {
          failureCode: "step_failed",
        }),
      ]),
    });

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    expect(recordsNamed("agent.turn.failed")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "gen_ai.conversation.id": harness.conversationId,
          "app.turn.id": turnId,
          "app.turn.engine": "core",
        }),
      }),
    ]);
    expect(recordsNamed("agent.turn.completed")).toEqual([]);
  });

  it("logs no start or end of a Turn outside development", async () => {
    harness = await createTurnHarness(testApp());

    await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();

    expect(recordsNamed("agent.turn.started")).toEqual([]);
    expect(recordsNamed("agent.turn.completed")).toEqual([]);
  });

  it("logs conversation.work.dead_lettered for each input of a Turn that failed on each try", async () => {
    // Injected fault: building the step's tools fails each time.
    harness = await createTurnHarness(testApp(), {
      tools: () => Promise.reject(new Error("The tool registry is down")),
    });

    const { turnId, inputId } = await harness.send({ text: "How many?" });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      failureCode: "attempts_exhausted",
    });
    expect(recordsNamed("conversation.work.dead_lettered")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "gen_ai.conversation.id": harness.conversationId,
          "app.turn.id": turnId,
          "app.turn.engine": "core",
          "app.conversation.source": "slack",
          // The last of four tries ends the Turn.
          "app.inbound.attempt_count": 5,
          "app.inbound.message_id": inputId,
          "app.inbound.pending_count": 0,
        }),
      }),
    ]);
  });
});
