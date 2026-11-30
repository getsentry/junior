import { getAppContext } from "@/app/context";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { eq } from "drizzle-orm";
import { registerLogRecordSink, type EmittedLogRecord } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import type { ToolDefinition } from "@/core/tool";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { TurnFailedError } from "@/core/turn/failure";
import { juniorTurnInbox } from "@/db/schema";
import { reportStepFacts } from "@/turn-steps/step-telemetry";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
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

// Instrumentation: the host gives a core Turn's steps and end main's spans,
// reports, and log context. A tools builder that throws stands in for a host
// failure. Core's reports are in advance-turn-failures.test.ts and
// turn-end-report.test.ts, the host's names in step-telemetry.test.ts.

const spans: ReturnType<typeof Sentry.spanToJSON>[] = [];
// The hook runs before a span has its end time.
const endedSpans: Parameters<typeof Sentry.spanToJSON>[0][] = [];
const events: Sentry.ErrorEvent[] = [];
let records: EmittedLogRecord[] = [];
let unregister: () => void;
let client: ReturnType<typeof Sentry.init>;
let harness: TurnHarness;

beforeAll(() => {
  client = Sentry.init({
    dsn: "https://public@example.com/1",
    tracesSampleRate: 1,
    defaultIntegrations: false,
    beforeSend: (event) => {
      events.push(event);
      return null;
    },
    transport: () => ({
      send: async () => ({ statusCode: 200 }),
      flush: async () => true,
    }),
  });
  client?.on("spanEnd", (span) => {
    spans.push(Sentry.spanToJSON(span));
    endedSpans.push(span);
  });
});

afterAll(async () => {
  await client?.close();
});

// An earlier file in the worker can end with a span still active. Its scope
// does not have this client, so bind the client to each test.
beforeEach(() => {
  if (client) Sentry.setCurrentClient(client);
  spans.length = 0;
  endedSpans.length = 0;
  events.length = 0;
  records = [];
  unregister = registerLogRecordSink((record) => records.push(record));
});

afterEach(async () => {
  unregister();
  await harness.close();
});

/** A tools builder that throws each of `failures` once, then gives `tools`. */
function failingTools(
  failures: Error[],
  tools: ToolDefinition[] = [],
): AdvanceTurnOptions["tools"] {
  const build = staticTools(tools);
  return (turn, inputs) => {
    const failure = failures.shift();
    return failure ? Promise.reject(failure) : build(turn, inputs);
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
    "app.turn.id": turnId,
    "user.id": ACTOR.userId,
    "app.actor.type": "user",
    "gen_ai.agent.name": getAppContext().config.bot.userName,
  };
}

describe("the failure reports of a core Turn's steps", () => {
  it("reports a step's failure through the host, and the step's spans and reports carry its log context", async () => {
    harness = await createTurnHarness(getAppContext(), {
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
    expect(failed?.attributes).toMatchObject(
      stepContext(harness.conversationId, turnId),
    );
    expect(sentryEventsOf("The tools could not be built")).toEqual([
      expect.objectContaining({
        user: expect.objectContaining({ id: ACTOR.userId }),
        tags: expect.objectContaining({
          "app.actor.type": "user",
          "gen_ai.agent.name": getAppContext().config.bot.userName,
        }),
      }),
    ]);
    // Main leaves the agent name off spans other than the agent's and its
    // tool calls'.
    const { "gen_ai.agent.name": _, ...chatContext } = stepContext(
      harness.conversationId,
      turnId,
    );
    expect(spans).toContainEqual(
      expect.objectContaining({
        attributes: expect.objectContaining({
          "sentry.op": "gen_ai.chat",
          ...chatContext,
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

  it("runs each step in main's agent span, with prompt assembly in its own span", async () => {
    harness = await createTurnHarness(getAppContext(), {
      tools: staticTools([sendTool([])]),
    });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    const { bot } = getAppContext().config;
    const op = (span: (typeof spans)[number]) => span.attributes?.["sentry.op"];
    const childOps = (parent: (typeof spans)[number] | undefined) =>
      spans.filter((span) => span.parent_span_id === parent?.span_id).map(op);
    const agents = spans.filter((span) => op(span) === "gen_ai.invoke_agent");
    // A step is one model request or one tool batch: the tool call, the
    // batch that runs it, then the reply.
    expect(
      agents.map((agent) => agent.attributes?.["app.turn.step_seq"]),
    ).toEqual([0, 1, 2]);
    for (const agent of agents) {
      expect(agent).toMatchObject({
        name: `invoke_agent ${bot.userName}`,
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
    harness = await createTurnHarness(getAppContext(), {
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
    harness = await createTurnHarness(getAppContext());
    const { bot } = getAppContext().config;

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

describe("the wake spans of a core Turn", () => {
  it("marks a wake that ends its Turn completed, and a wake that finds no work no_work", async () => {
    harness = await createTurnHarness(getAppContext());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Both done." }),
    ]);
    // Each input sends a wake. The first wake runs both inputs' Turn.
    await harness.append({ text: "Summarize it." });
    await harness.append({ text: "And list the owners." });

    await harness.runUntilIdle();

    expect(workerOutcomes()).toEqual(["completed", "no_work"]);
  });

  it("marks a wake whose Turn failed failed", async () => {
    harness = await createTurnHarness(getAppContext(), {
      tools: failingTools([
        new TurnFailedError("The tools could not be built", {
          failureCode: "agent_run_failed",
        }),
      ]),
    });

    await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    expect(workerOutcomes()).toEqual(["failed"]);
  });

  it("marks a wake whose Turn waits waiting", async () => {
    harness = await createTurnHarness(getAppContext(), {
      tools: staticTools([waitTool("auth:plugin:github")]),
    });
    await setModelReplies([signInCallReply()]);

    await harness.send({ text: "Open the PR." });
    await harness.runUntilIdle();

    expect(workerOutcomes()).toEqual(["waiting"]);
  });

  it("marks a wake that leaves its Turn for the next wake yielded", async () => {
    harness = await createTurnHarness(getAppContext(), {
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
    harness = await createTurnHarness(getAppContext(), {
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
      "app.turn.id": turnId,
    };
    expect(spansOf("chat.turn")).toEqual([
      expect.objectContaining({
        ...timing,
        status: "ok",
        attributes: expect.objectContaining({
          ...base,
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
          "messaging.destination.name": harness.location.channelId,
          "gen_ai.request.model": getAppContext().config.bot.modelId,
          "app.ai.outcome": "success",
          "app.ai.assistant_messages": 2,
          "app.ai.tool_call_count": 1,
          "app.ai.tool_results": 1,
          "app.ai.tool_error_results": 0,
        }),
      }),
    ]);
  });

  it("marks the end spans of a failed Turn as errors", async () => {
    harness = await createTurnHarness(getAppContext(), {
      tools: failingTools([
        new TurnFailedError("The tools could not be built", {
          failureCode: "agent_run_failed",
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
        }),
      }),
    ]);
  });

  it("carries the oldest input's delivery lag on chat.turn, and leaves out a negative one", async () => {
    harness = await createTurnHarness(getAppContext());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Done." }),
      createAssistantMessage({ type: "text", text: "Done again." }),
    ]);
    const db = harness.engineCtx.executor.db();
    /** Sends an input that ingress received `lagMs` after its send. */
    async function sendReceivedAfter(lagMs: number) {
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
    }

    await sendReceivedAfter(250);
    // A clock that runs behind gives a negative lag.
    await sendReceivedAfter(-1_000);

    const [lagged, skewed] = spansOf("chat.turn");
    expect(lagged?.attributes).toMatchObject({
      "app.turn.delivery_lag_ms": 250,
    });
    expect(skewed?.attributes).toBeDefined();
    expect(skewed?.attributes).not.toHaveProperty("app.turn.delivery_lag_ms");
  });

  it("gives a Turn that a local input started no chat.reply", async () => {
    harness = await createTurnHarness(getAppContext(), {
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
