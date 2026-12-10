import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareModelSpans,
  modelSpansByConversation,
} from "./check-model-spans.mjs";

function span(attributes, type = "span") {
  return JSON.stringify({
    schema_version: 1,
    type,
    attributes: { sdk: attributes },
  });
}

function results(...cases) {
  return {
    testResults: [
      {
        assertionResults: cases.map(([fullName, llmCalls, conversationId]) => {
          const run = { usage: { metadata: { llmCalls } } };
          if (conversationId) run.artifacts = { conversationId };
          return { fullName, meta: { harness: { run } } };
        }),
      },
    ],
  };
}

test("counts model spans by conversation, without judge calls or eval output", () => {
  const ndjson = [
    span({ "sentry.op": "gen_ai.decide", "gen_ai.conversation.id": "a" }),
    span({ "sentry.op": "gen_ai.chat", "gen_ai.conversation.id": "a" }),
    span({
      "sentry.op": "gen_ai.chat",
      "gen_ai.conversation.id": "a",
      "gen_ai.prompt.name": "junior-evals.judge",
    }),
    span({ "sentry.op": "gen_ai.execute_tool", "gen_ai.conversation.id": "a" }),
    span({ "sentry.op": "gen_ai.generate_content" }),
    span({ "sentry.op": "gen_ai.chat" }, "client_report"),
    "[evals] Preparing Postgres template",
    "",
  ].join("\n");

  assert.deepEqual(
    modelSpansByConversation(ndjson),
    new Map([
      ["a", 2],
      ["", 1],
    ]),
  );
});

test("lists cases whose usage misses spans that the SDK sent", () => {
  const spans = new Map([
    ["a", 4],
    ["b", 1],
  ]);

  assert.deepEqual(
    compareModelSpans(
      results(["late spans", 1, "a"], ["match", 1, "b"], ["no dsn", 2]),
      spans,
    ),
    {
      sent: 5,
      counted: 4,
      unattributed: 0,
      mismatches: [{ name: "late spans", sent: 4, calls: 1 }],
    },
  );
});
