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
import { TurnFailedError } from "@/core/turn/failure";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { sendCallReply, sendTool, staticTools } from "../fixtures/turn-engine";
import {
  ACTOR,
  createTurnHarness,
  type TurnHarness,
} from "../fixtures/turn-harness";

// Instrumentation: the Sentry reports and the log context of a core Turn's
// steps, under main's event names, through the host's wake consumer. A tools
// builder that throws stands in for a host failure in a step.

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

function sentryEvent(eventId: string | null) {
  return events.find((event) => event.event_id === eventId);
}

// Other reports, such as of the embedding requests, can come in the same step.
function sentryEventsOf(message: string) {
  return events.filter(
    (event) => event.exception?.values?.[0]?.value === message,
  );
}

/** Main's run context on a step's logs, captures and spans. */
function stepContext(conversationId: string) {
  return {
    "gen_ai.conversation.id": conversationId,
    "user.id": ACTOR.userId,
    "app.actor.type": "user",
    "gen_ai.agent.name": getChatConfig().bot.userName,
  };
}

describe("the failure reports of a core Turn's steps", () => {
  it("reports a step error that the queue retries, in the step's log context", async () => {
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
    expect(failed?.attributes).toMatchObject({
      ...stepContext(harness.conversationId),
      "app.worker.elapsed_ms": expect.any(Number),
      "exception.message": "The tools could not be built",
    });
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
          ...stepContext(harness.conversationId),
        }),
      }),
    );
  });

  it("reports main's last retry and failed Turn when every try of a step throws", async () => {
    harness = await createTurnHarness({
      tools: () => Promise.reject(new Error("The tools could not be built")),
    });

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn).toMatchObject({
      state: "failed",
      endReason: "attempts_exhausted",
      failureCode: "agent_run_failed",
    });
    expect(recordsNamed("conversation.work.failed")).toHaveLength(4);
    expect(
      recordsNamed("conversation.work.retry.exhausted").map(
        (record) => record.attributes,
      ),
    ).toEqual([
      expect.objectContaining({
        ...stepContext(harness.conversationId),
        "app.run.id": turnId,
        "app.worker.retry_count": 4,
      }),
    ]);
    expect(
      recordsNamed("conversation.turn.agent_run_failed").map(
        (record) => record.attributes,
      ),
    ).toEqual([
      expect.objectContaining({
        ...stepContext(harness.conversationId),
        "app.conversation_id": harness.conversationId,
        "app.run_id": turnId,
        "app.turn_id": turnId,
      }),
    ]);
    // The Turn keeps the failed Turn's event, not the last retry's.
    expect(sentryEvent(turn.failureEventId)).toMatchObject({
      extra: expect.objectContaining({ "app.turn_id": turnId }),
      user: expect.objectContaining({ id: ACTOR.userId }),
    });
  });

  it("reports a host's TurnFailedError as main's failed agent run", async () => {
    harness = await createTurnHarness({
      tools: failingTools([
        new TurnFailedError("The prompt could not be built", {
          failureCode: "agent_run_failed",
        }),
      ]),
    });

    const { turnId } = await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn).toMatchObject({
      state: "failed",
      failureCode: "agent_run_failed",
    });
    expect(recordsNamed("conversation.work.failed")).toEqual([]);
    expect(
      recordsNamed("agent.turn.execution.failed").map(
        (record) => record.attributes,
      ),
    ).toEqual([
      expect.objectContaining({
        ...stepContext(harness.conversationId),
        "app.ai.execution_failure_reason": "agent_run_failed",
        "exception.message": "The prompt could not be built",
      }),
    ]);
    expect(sentryEvent(turn.failureEventId)).toMatchObject({
      exception: {
        values: [
          expect.objectContaining({ value: "The prompt could not be built" }),
        ],
      },
      user: expect.objectContaining({ id: ACTOR.userId }),
    });
  });
});
