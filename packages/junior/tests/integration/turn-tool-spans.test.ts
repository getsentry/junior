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
import { McpToolError } from "@/chat/mcp/errors";
import { juniorConversations } from "@/db/schema";
import * as Sentry from "@/chat/sentry";
import type { ToolDefinition } from "@/core/tool";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";

// Instrumentation: the `gen_ai.execute_tool` spans of a core Turn and the
// reports of its tool calls that throw, under main's names and attributes.

const spans: ReturnType<typeof Sentry.spanToJSON>[] = [];
const events: Sentry.ErrorEvent[] = [];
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
});

afterEach(async () => {
  await harness.close();
});

/** A tool that gives `details` for its `query`, or throws `failure`. */
function lookupTool(failure?: Error): ToolDefinition {
  return {
    name: "lookup",
    description: "Looks up a record.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    replay: "safe",
    execute: (args) =>
      failure
        ? Promise.reject(failure)
        : Promise.resolve({
            content: [{ type: "text", text: "found" }],
            details: { record: `record for ${String(args["query"])}` },
          }),
  };
}

async function runLookup(
  tools: ToolDefinition[] | AdvanceTurnOptions["tools"],
  visibility?: "public",
  queries = ["q-1"],
) {
  harness = await createTurnHarness({ tools });
  await setModelReplies([
    createAssistantMessage({
      type: "toolCalls",
      calls: queries.map((query, index) => ({
        name: "lookup",
        arguments: { query },
        id: `call-${index + 1}`,
      })),
    }),
    createAssistantMessage({ type: "text", text: "Done." }),
  ]);
  const { turnId } = await harness.send({ text: "Look it up." });
  if (visibility) {
    await harness.engineCtx.executor
      .db()
      .update(juniorConversations)
      .set({ visibility })
      .where(eq(juniorConversations.conversationId, harness.conversationId));
  }
  await harness.runUntilIdle();
  await expect(harness.turn(turnId)).resolves.toMatchObject({
    state: "completed",
  });
}

function toolSpans() {
  return spans.filter(
    (span) => span.attributes?.["sentry.op"] === "gen_ai.execute_tool",
  );
}

function toolSpan() {
  const found = toolSpans();
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe("the tool-call spans of a core Turn", () => {
  it("records a call's tool and the metadata of its arguments and result in a private Conversation", async () => {
    await runLookup([lookupTool()]);

    const span = toolSpan();
    expect(span.name).toBe("execute_tool lookup");
    expect(span.status).toBe("ok");
    const result = JSON.stringify({ record: "record for q-1" });
    expect(span.attributes).toMatchObject({
      "gen_ai.tool.name": "lookup",
      "gen_ai.tool.call.id": "call-1",
      "gen_ai.tool.description": "Looks up a record.",
      "gen_ai.tool.type": "function",
      "gen_ai.tool.call.arguments": JSON.stringify({
        type: "object",
        chars: JSON.stringify({ query: "q-1" }).length,
        keys: ["query"],
      }),
      "gen_ai.tool.call.arguments.keys": ["query"],
      "gen_ai.tool.call.result": JSON.stringify({
        type: "object",
        chars: result.length,
        keys: ["record"],
      }),
      "gen_ai.tool.call.result.type": "object",
      "gen_ai.tool.call.result.size": result.length,
    });
  });

  it("records a call's arguments and result in a public Conversation", async () => {
    await runLookup([lookupTool()], "public");

    expect(toolSpan().attributes).toMatchObject({
      "gen_ai.tool.call.arguments": JSON.stringify({ query: "q-1" }),
      "gen_ai.tool.call.result": JSON.stringify({ record: "record for q-1" }),
    });
  });

  it("fails the span of a call that throws, and reports an unexpected throw", async () => {
    await runLookup([lookupTool(new Error("The lookup broke"))]);

    const span = toolSpan();
    expect(span.status).toBe("error");
    expect(span.attributes).toMatchObject({ "error.type": "Error" });
    expect(span.attributes).not.toHaveProperty("gen_ai.tool.call.result");
    expect(events).toContainEqual(
      expect.objectContaining({
        exception: expect.objectContaining({
          values: [expect.objectContaining({ value: "The lookup broke" })],
        }),
        extra: expect.objectContaining({
          "gen_ai.tool.name": "lookup",
          "gen_ai.tool.call.id": "call-1",
          "error.type": "Error",
        }),
      }),
    );
  });

  it("does not report an expected tool failure", async () => {
    await runLookup([lookupTool(new McpToolError("The record is gone"))]);

    expect(toolSpan().attributes).toMatchObject({
      "error.type": "tool_error",
    });
    expect(
      events.filter(
        (event) => event.exception?.values?.[0]?.value === "The record is gone",
      ),
    ).toEqual([]);
  });

  it("sets the span attributes that the host gives for a call on that call's span only", async () => {
    await runLookup(
      () =>
        Promise.resolve({
          definitions: [lookupTool()],
          hooks: {
            beforeBatch: () =>
              Promise.resolve({
                spanAttributes: new Map([["call-2", { "app.test.mark": "x" }]]),
              }),
          },
          close: () => {},
        }),
      undefined,
      ["q-1", "q-2"],
    );

    const byCall = new Map(
      toolSpans().map((span) => [
        span.attributes?.["gen_ai.tool.call.id"],
        span.attributes,
      ]),
    );
    expect(byCall.get("call-2")).toMatchObject({ "app.test.mark": "x" });
    expect(byCall.get("call-1")).toBeDefined();
    expect(byCall.get("call-1")).not.toHaveProperty("app.test.mark");
  });
});
