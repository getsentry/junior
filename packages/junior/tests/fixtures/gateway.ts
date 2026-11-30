// The AI Gateway of a whole test app, faked at its HTTP edge, so one fake
// serves both Turn engines. The agent model answers from the test's script.
// Every other model call, such as a title or an embedding, gets a fixed valid
// answer, so background work finishes. A request that the fake cannot answer
// fails the test's drain.
import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";

const GATEWAY = "https://ai-gateway.vercel.sh";
const AGENT_MODEL = "anthropic/claude-opus-5.5";
const EMBEDDING_DIMENSIONS = 1536;

/** What the agent model answers to one request. */
interface AgentStep {
  text: string;
  /** Answer after `release()`; call `onRequest` when the request comes. */
  hold?: { onRequest(): void; release(): void; until: Promise<void> };
}

/**
 * A reply that waits until `release()`, or until the client aborts its
 * request. `requested` resolves when the request comes.
 */
export interface HeldReply {
  step: AgentStep;
  requested: Promise<void>;
  release(): void;
}

/** A reply that the model sends only after `release()`. */
export function heldReply(text: string): HeldReply {
  let onRequest!: () => void;
  const requested = new Promise<void>((resolve) => {
    onRequest = resolve;
  });
  let release!: () => void;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    step: { text, hold: { onRequest, release, until } },
    requested,
    release,
  };
}

// One streamed Anthropic Messages text reply, as the gateway sends it.
function anthropicStream(text: string): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_gateway_fixture",
        type: "message",
        role: "assistant",
        model: AGENT_MODEL,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return HttpResponse.text(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minItems?: number;
};

// The smallest value that a structured output schema accepts.
function sampleOf(schema: JsonSchema): unknown {
  if (schema.enum) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case "object":
      return Object.fromEntries(
        (schema.required ?? []).map((key) => [
          key,
          sampleOf(schema.properties?.[key] ?? {}),
        ]),
      );
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () =>
        sampleOf(schema.items ?? {}),
      );
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      return "fixture";
  }
}

/**
 * Install the fake for the current test. The agent model answers each
 * request with the next step of the script, after `reply()`.
 */
export function installGateway() {
  const script: AgentStep[] = [];
  const holds: Array<() => void> = [];
  let agentRequests = 0;
  const unexpected: string[] = [];
  mswServer.use(
    http.post(`${GATEWAY}/v1/messages`, async ({ request }) => {
      const body = (await request.json()) as { model?: string };
      if (body.model !== AGENT_MODEL) return anthropicStream("Fixture title");
      agentRequests += 1;
      const step = script.shift();
      if (!step) {
        unexpected.push(`agent model request ${agentRequests}`);
        return HttpResponse.json(
          { error: { type: "invalid_request_error", message: "No reply" } },
          { status: 400 },
        );
      }
      if (step.hold) {
        step.hold.onRequest();
        holds.push(step.hold.release);
        // A stopped Turn aborts its model request. Then the client is gone,
        // and the held reply is never sent.
        const aborted = new Promise<"aborted">((resolve) => {
          request.signal.addEventListener("abort", () => resolve("aborted"));
        });
        if ((await Promise.race([step.hold.until, aborted])) === "aborted") {
          return HttpResponse.error();
        }
      }
      return anthropicStream(step.text);
    }),
    http.post(`${GATEWAY}/v4/ai/embedding-model`, async ({ request }) => {
      const body = (await request.json()) as { values: string[] };
      const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
        i === 0 ? 1 : 0,
      );
      return HttpResponse.json({
        embeddings: body.values.map(() => vector),
        usage: { tokens: body.values.length },
      });
    }),
    http.post(`${GATEWAY}/v4/ai/language-model`, async ({ request }) => {
      const body = (await request.json()) as {
        responseFormat?: { schema?: JsonSchema };
      };
      const schema = body.responseFormat?.schema;
      return HttpResponse.json({
        content: [
          {
            type: "text",
            text: schema ? JSON.stringify(sampleOf(schema)) : "fixture",
          },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1 },
          outputTokens: { total: 1, text: 1 },
        },
        warnings: [],
      });
    }),
  );
  return {
    /** Add steps that the agent model answers in order. */
    reply(...steps: Array<HeldReply | string>): void {
      script.push(
        ...steps.map((step) =>
          typeof step === "string" ? { text: step } : step.step,
        ),
      );
    },
    /** Send every held reply, so no request outlives the test. */
    releaseHeld: () => {
      for (const release of holds.splice(0)) release();
    },
    /** How many requests the agent model got. */
    agentRequests: () => agentRequests,
    /** Agent requests that had no step left, since the last call. */
    takeUnexpected: () => unexpected.splice(0),
  };
}
