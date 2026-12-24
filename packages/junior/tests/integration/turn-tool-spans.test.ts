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
import { juniorThreads } from "@/db/schema";
import * as Sentry from "@/chat/sentry";
import { findTurnRequester } from "@/turn-records/requester";
import { turnToolHooks } from "@/turn-steps/tool-hooks";
import { createTurnToolReview } from "@/turn-steps/tool-review";
import type { ToolDefinition } from "@/core/tool";
import type { TestToolsBuilder } from "../fixtures/turn-engine";
import { setModelReplies } from "../fixtures/ai-emulator";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createEngineFixture } from "../fixtures/engine";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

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

beforeEach(() => {
  if (client) Sentry.setCurrentClient(client);
  spans.length = 0;
  events.length = 0;
});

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
  tools: ToolDefinition[] | TestToolsBuilder,
  visibility?: "public",
  queries = ["q-1"],
  callName = "lookup",
) {
  harness = await createTurnHarness(testApp(), { tools });
  await setModelReplies([
    createAssistantMessage({
      type: "toolCalls",
      calls: queries.map((query, index) => ({
        name: callName,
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
      .update(juniorThreads)
      .set({ visibility })
      .where(eq(juniorThreads.threadId, harness.threadId));
  }
  await harness.runUntilIdle();
  await expect(harness.turn(turnId)).resolves.toMatchObject({
    state: "completed",
  });
}

const reviewedLookup =
  (dispatcher = "lookup"): TestToolsBuilder =>
  async (turn) => {
    const app = testApp();
    const ctx = { executor: testApp().sql };
    return {
      definitions: [{ ...lookupTool(), name: dispatcher, sequential: true }],
      hooks: turnToolHooks({
        ctx,
        limits: app.config.bot,
        gated: false,
        turnId: turn.turnId,
        recordStart: async () => {},
        review: await createTurnToolReview(
          { ...ctx, app },
          turn,
          { startSeq: 0, history: [] },
          await findTurnRequester({ ...ctx, app }, turn),
          () => undefined,
        ),
        tools: new Map([
          [
            dispatcher,
            {
              description: "Looks up a record.",
              inputSchema: { type: "object", properties: {} },
              approvalMode: "review",
            },
          ],
        ]),
        prepareCall: async (call, tool) => ({
          toolName: "lookup",
          tool,
          input: call.arguments,
        }),
        routes: {
          catalogTools: {},
          modelToolNames: new Set([dispatcher]),
          scriptTools: {},
        },
        workspace: { writeFiles: async () => {} },
      }),
      onSilentEnd: () => Promise.resolve([]),
      beforeRequest: () => Promise.resolve(),
      afterReply: () => Promise.resolve([]),
      close: () => {},
    };
  };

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
  afterEach(async () => {
    await harness.close();
  });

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
      "app.tool_call.result.model_chars": "found".length,
    });
  });

  it("records a call's arguments and result in a public Conversation", async () => {
    await runLookup([lookupTool()], "public");

    expect(toolSpan().attributes).toMatchObject({
      "gen_ai.tool.call.arguments": JSON.stringify({ query: "q-1" }),
      "gen_ai.tool.call.result": JSON.stringify({ record: "record for q-1" }),
    });
  });

  it("fails the span of a call that throws, and the host's report adds to that span", async () => {
    await runLookup([lookupTool(new Error("The lookup broke"))]);

    const span = toolSpan();
    expect(span.status).toBe("error");
    expect(span.attributes).toMatchObject({
      "error.type": "Error",
      "gen_ai.tool.call.arguments.keys": ["query"],
    });
    expect(span.attributes).not.toHaveProperty("gen_ai.tool.call.result");
    expect(events).toContainEqual(
      expect.objectContaining({
        exception: expect.objectContaining({
          values: [expect.objectContaining({ value: "The lookup broke" })],
        }),
      }),
    );
  });

  it("names the catalog tool that an executeTool call runs, as main", async () => {
    mockGuardianModel(["allow"]);
    await runLookup(
      reviewedLookup("executeTool"),
      undefined,
      ["q-1"],
      "executeTool",
    );

    expect(toolSpan().attributes).toMatchObject({
      "gen_ai.tool.dispatcher.name": "executeTool",
      "gen_ai.tool.name": "lookup",
      "gen_ai.tool.description": "Looks up a record.",
      "app.guardian.decision": "allow",
    });
  });

  it("records Guardian's decision and rule on the span of each reviewed call", async () => {
    mockGuardianModel(["allow", "deny"]);
    await runLookup(reviewedLookup(), undefined, ["q-1", "q-2"]);

    const byCall = Object.fromEntries(
      toolSpans().map((span) => [
        span.attributes?.["gen_ai.tool.call.id"],
        span.attributes,
      ]),
    );
    expect(byCall["call-1"]).toMatchObject({
      "app.guardian.decision": "allow",
    });
    expect(byCall["call-1"]).not.toHaveProperty("app.guardian.rule");
    expect(byCall["call-2"]).toMatchObject({
      "app.guardian.decision": "deny",
      "app.guardian.rule": "data_exposure",
    });
  });
});

describe("the span of a tool call that a plugin hook refuses", () => {
  it("records the refusal's error type and reason and sends no error event, directly and from a script", async () => {
    const fixture = await createEngineFixture();
    fixture.model.reply(
      {
        text: "",
        toolCalls: [{ name: "bash", arguments: { command: "sleep 240" } }],
      },
      {
        text: "",
        toolCalls: [
          {
            name: "codemode",
            arguments: {
              code: 'return await tools.bash({ command: "sleep 60" });',
            },
          },
        ],
      },
      "Done.",
    );
    await fixture.mention({ text: "Wait for it.", ts: "1712345.000100" });
    await fixture.drain();

    const refusal = {
      "error.type": "tool_input_error",
      "app.tool_error.reason": "bash_sleep",
    };
    expect(
      toolSpans()
        .map((span) => span.attributes)
        .filter((attributes) => attributes?.["gen_ai.tool.name"] === "bash"),
    ).toEqual([
      expect.objectContaining(refusal),
      expect.objectContaining({
        ...refusal,
        "gen_ai.tool.dispatcher.name": "codemode",
      }),
    ]);
    expect(events).toEqual([]);
  });
});
