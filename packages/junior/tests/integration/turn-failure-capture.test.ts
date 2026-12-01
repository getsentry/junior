import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { getChatConfig } from "@/chat/config";
import { registerLogRecordSink, type EmittedLogRecord } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import type { ToolDefinition } from "@/core/tool";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { sendCallReply, sendTool, staticTools } from "../fixtures/turn-engine";
import {
  ACTOR,
  createTurnHarness,
  type TurnHarness,
} from "../fixtures/turn-harness";

// Instrumentation: the host's wake consumer reports a core Turn's step
// failures and gives its steps main's spans and log context. A tools builder
// that throws stands in for a host failure in a step. Core's reports are in
// advance-turn-failures.test.ts, and the host's names in
// step-telemetry.test.ts.

const spans: ReturnType<typeof Sentry.spanToJSON>[] = [];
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
    "gen_ai.agent.name": getChatConfig().bot.userName,
  };
}

describe("the failure reports of a core Turn's steps", () => {
  it("reports a step's failure through the host, and the step's spans and reports carry its log context", async () => {
    harness = await createTurnHarness({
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
          "gen_ai.agent.name": getChatConfig().bot.userName,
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
    harness = await createTurnHarness({ tools: staticTools([sendTool([])]) });
    await setModelReplies([
      sendCallReply(),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    const { bot } = getChatConfig();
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
    expect(childOps(toolCall)).toEqual(["agent.step.prepare", "gen_ai.chat"]);
    expect(childOps(batch)).toEqual(["gen_ai.execute_tool"]);
    expect(childOps(reply)).toEqual(
      expect.arrayContaining(["agent.step.prepare", "gen_ai.chat"]),
    );
  });
});
