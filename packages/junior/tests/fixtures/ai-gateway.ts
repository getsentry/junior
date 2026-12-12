// Routes the test app's AI Gateway calls to `emulate`, so one model serves
// both Turn engines. The forward handler authors no answer: emulator rules
// script the agent model. `emulate` 0.15.0 has no embeddings route, so a
// custom emulator answers embeddings and passes other paths to the AI
// service. Delete those routes when upstream serves embeddings.
import type { Emulator } from "emulate";
import { bypass, http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { setModelRules, type ModelRule } from "./ai-emulator";
import { startAiEmulator } from "./ai-emulator-server";

export const AGENT_MODEL = "anthropic/claude-opus-5.5";
/** The refusal fallback model that a test can set. The script answers it. */
export const REFUSAL_FALLBACK_MODEL = "openai/gpt-6-astra";
/** An agent model that reads no images. The script answers it. */
export const TEXT_ONLY_MODEL = "deepseek/deepseek-v4-pro";

/** What a transcription request sent: the file comes only by its URL. */
export interface TranscriptionRequest {
  audio: string;
  providerOptions: { elevenlabs: { diarize: boolean; sourceUrl: string } };
}

/**
 * An answer of the transcription model: the text of a transcript, or a
 * failure whose message `error` makes from the request.
 */
export type TranscriptionAnswer =
  | { text: string }
  | { error: (request: TranscriptionRequest) => string };

/** The default vision model. `describeImages()` scripts its answers. */
export const VISION_MODEL = "openai/gpt-5.6-sol";
const EMBEDDING_DIMENSIONS = 1536;

let gatewayEmulator: Promise<Emulator> | undefined;

// One per test worker, as the AI emulator.
function startGatewayEmulator(): Promise<Emulator> {
  gatewayEmulator ??= (async () => {
    const [{ createEmulator, defineEmulator }, ai] = await Promise.all([
      import("emulate"),
      startAiEmulator(),
    ]);
    const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
      i === 0 ? 1 : 0,
    );
    const service = defineEmulator({
      name: "aigateway",
      state: () => ({}),
      setup({ app }) {
        app.post("/v4/ai/embedding-model", async (c) => {
          const { values } = (await c.req.json()) as { values: string[] };
          // Like the embedding providers, which reject a lone surrogate.
          if (values.some((value) => /\p{Cs}/u.test(value))) {
            return c.json(
              { error: { message: "input contains an unpaired surrogate" } },
              400,
            );
          }
          return c.json({
            embeddings: values.map(() => vector),
            usage: { tokens: values.length },
          });
        });
        app.post("/v1/embeddings", async (c) => {
          const { input } = (await c.req.json()) as {
            input: string | string[];
          };
          const inputs = Array.isArray(input) ? input : [input];
          return c.json({
            object: "list",
            data: inputs.map((_, index) => ({
              object: "embedding",
              index,
              embedding: vector,
            })),
            usage: {
              prompt_tokens: inputs.length,
              total_tokens: inputs.length,
            },
          });
        });
        app.notFound((c) => {
          const url = new URL(c.req.url);
          return fetch(
            new Request(new URL(url.pathname + url.search, ai.url), c.req.raw),
          );
        });
      },
    });
    return await createEmulator({ service, port: 0 });
  })();
  return gatewayEmulator;
}

/**
 * Send the app's embedding calls to the gateway emulator, which gives every
 * text the same vector. Returns the texts of each call. `fail` can answer a
 * call with an error response instead.
 */
export async function routeEmbeddings(
  fail?: (texts: string[]) => Response | undefined,
): Promise<string[][]> {
  const emulator = await startGatewayEmulator();
  const calls: string[][] = [];
  mswServer.use(
    http.post(
      "https://ai-gateway.vercel.sh/v4/ai/embedding-model",
      async ({ request }) => {
        const body = await request.text();
        const texts = (JSON.parse(body) as { values: string[] }).values;
        calls.push(texts);
        const failure = fail?.(texts);
        if (failure) return failure;
        return await fetch(
          bypass(new URL("/v4/ai/embedding-model", emulator.url), {
            method: "POST",
            headers: request.headers,
            body,
            signal: request.signal,
          }),
        );
      },
    ),
  );
  return calls;
}

/** What one agent model request sent, in the Anthropic Messages shape. */
export interface AgentPrompt {
  /** The system prompt, with its text blocks joined. */
  system: string;
  messages: Array<{
    role: string;
    content: string | Array<Record<string, unknown>>;
  }>;
  tools: Array<{ name: string; description?: string; input_schema?: unknown }>;
  /** The reasoning effort that the request asks for. */
  effort: string | undefined;
  /** The model that the request asks for. */
  model: string | undefined;
}

interface MessagesBody {
  model?: string;
  max_tokens?: number;
  system?: string | Array<{ text?: string }>;
  messages?: AgentPrompt["messages"];
  tools?: AgentPrompt["tools"];
  output_config?: { effort?: string };
}

function agentPrompt(body: MessagesBody): AgentPrompt {
  const system =
    typeof body.system === "string"
      ? body.system
      : (body.system ?? []).map((block) => block.text ?? "").join("\n");
  return {
    system,
    messages: body.messages ?? [],
    tools: body.tools ?? [],
    effort: body.output_config?.effort,
    model: body.model,
  };
}

/**
 * The request body that the emulator takes. The agent model takes system
 * messages after the first message, as AI Gateway does, but the emulator
 * rejects them. So their blocks move to the end of the system prompt, as
 * pi-ai does for a model without that support.
 */
function emulatorBody(
  body: ArrayBuffer | undefined,
  messages: MessagesBody,
): ArrayBuffer | string | undefined {
  const system = (messages.messages ?? []).filter(
    (message) => message.role === "system",
  );
  if (system.length === 0) return body;
  const blocks = system.flatMap((message) =>
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content,
  );
  return JSON.stringify({
    ...messages,
    system: [
      ...(typeof messages.system === "string"
        ? [{ type: "text", text: messages.system }]
        : (messages.system ?? [])),
      ...blocks,
    ],
    messages: (messages.messages ?? []).filter(
      (message) => message.role !== "system",
    ),
  });
}

/**
 * The emulator's Messages stream, with `tokens` read from the cache in its
 * usage, as the provider reports a cached prefix. Unchanged without tokens.
 */
async function withCachedPrefix(
  response: Response,
  tokens: number | undefined,
): Promise<Response> {
  if (!tokens || !response.ok) return response;
  const events = (await response.text()).split("\n").map((line) => {
    if (!line.startsWith("data: ")) return line;
    const event = JSON.parse(line.slice("data: ".length)) as {
      type?: string;
      message?: { usage?: Record<string, unknown> };
    };
    if (event.type !== "message_start" || !event.message?.usage) return line;
    event.message.usage["cache_read_input_tokens"] = tokens;
    return `data: ${JSON.stringify(event)}`;
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(events.join("\n"), {
    status: response.status,
    headers,
  });
}

/** The text blocks of a prompt's messages, in order. */
export function messageTexts(prompt: AgentPrompt): string[] {
  return prompt.messages.flatMap((message) =>
    typeof message.content === "string"
      ? [message.content]
      : message.content.flatMap((block) =>
          typeof block["text"] === "string" ? [block["text"]] : [],
        ),
  );
}

/** What the agent model answers to one request. */
export interface AgentStep {
  /** The reply text, or a function of the request that returns it. */
  text: string | ((prompt: AgentPrompt) => string);
  /** Tool calls after the text. Arguments can read the request. */
  toolCalls?: Array<{
    name: string;
    arguments:
      | Record<string, unknown>
      | ((prompt: AgentPrompt) => Record<string, unknown>);
    /** The call's id, such as an earlier call's id that a replay reuses. */
    id?: string;
  }>;
  /** Fail the request with this error instead. */
  error?: { status: number; message: string };
  /** Answer after `release()`; call `onRequest` when the request comes. */
  hold?: { onRequest(): void; release(): void; until: Promise<void> };
  /**
   * The worker that sends this request stops: the queue counts it dead.
   * Its request gets no answer, or, with `hold`, the answer after
   * `release()`, as a stalled worker that comes back.
   */
  lostWorker?: true;
  /** The reply ends with the stop reason `refusal`, as a safety block. */
  refusal?: true;
  /** The reply ends at the output limit, with the stop reason `length`. */
  cutOff?: true;
}

/** A model request whose worker dies before the answer, as a killed one. */
export const LOST_WORKER: AgentStep = { text: "", lostWorker: true };

/**
 * A reply that waits until `release()`, or until the client aborts its
 * request. `requested` resolves when the request comes.
 */
export interface HeldReply {
  step: AgentStep;
  requested: Promise<void>;
  release(): void;
}

/** A reply, its text or a step, that the model sends only after `release()`. */
export function heldReply(reply: string | Omit<AgentStep, "hold">): HeldReply {
  let onRequest!: () => void;
  const requested = new Promise<void>((resolve) => {
    onRequest = resolve;
  });
  let release!: () => void;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    step: {
      ...(typeof reply === "string" ? { text: reply } : reply),
      hold: { onRequest, release, until },
    },
    requested,
    release,
  };
}

function replyEvents(
  step: AgentStep,
  prompt: AgentPrompt,
  request: number,
): NonNullable<ModelRule["reply"]> {
  const text = typeof step.text === "string" ? step.text : step.text(prompt);
  return [
    ...(text ? [{ type: "text" as const, text }] : []),
    ...(step.toolCalls ?? []).map((call, index) => ({
      type: "tool_call" as const,
      name: call.name,
      arguments:
        typeof call.arguments === "function"
          ? call.arguments(prompt)
          : call.arguments,
      id: call.id ?? `toolu_parity_${request}_${index}`,
    })),
  ];
}

/**
 * Route the app's gateway calls to the emulator for the current test. The
 * agent model, the refusal fallback model and the text-only model answer
 * each request with the next step of the script, after `reply()`. Other
 * models get the emulator's default answers.
 */
export async function installGateway(
  options: {
    /**
     * Ends the worker of a request that a `lostWorker` step answers. Its
     * run goes on when `returns` resolves, if a hold sets it.
     */
    loseWorker?: (returns?: Promise<void>) => void;
    /**
     * The prefix tokens that each agent answer and warmup reports read from
     * the cache. The emulator reports none, so without it no idle period
     * has a prefix to warm.
     */
    cachedPrefixTokens?: number;
  } = {},
) {
  const emulator = await startGatewayEmulator();
  const script: AgentStep[] = [];
  // Steps for the requests whose messages contain a text, such as a child
  // agent's task, which runs beside its parent in any order.
  const routes: Array<{ match: string; steps: AgentStep[] }> = [];
  const holds: Array<() => void> = [];
  const lostRequests: Array<() => void> = [];
  // The answers of the decision model's next requests, in order.
  const decisions: Array<Record<string, unknown>> = [];
  // The holds of the decisions that `decideHeld` added, by their answers.
  const decisionHolds = new Map<
    Record<string, unknown>,
    NonNullable<AgentStep["hold"]>
  >();
  // The objects that answer structured requests whose body has a text.
  const objects: Array<{ match: string; value: unknown }> = [];
  const prompts: AgentPrompt[] = [];
  // The vision model's next answers, in order, and its requests.
  const imageSummaries: string[] = [];
  const visionPrompts: AgentPrompt[] = [];
  // The transcription model's next answers, in order, and its requests.
  const transcriptions: TranscriptionAnswer[] = [];
  const transcriptionRequests: TranscriptionRequest[] = [];
  // The AI Gateway session of each agent request, by `x-session-affinity`.
  const sessions: Array<string | null> = [];
  const unexpected: string[] = [];
  // The cache warmup requests: one-token requests of the agent model, and
  // the waits for the first one.
  const warmups: AgentPrompt[] = [];
  const warmupWaits: Array<() => void> = [];
  // The rules answer one agent request at a time, so a request sets them
  // and reaches the emulator before the next request does.
  let ruleLock = Promise.resolve();

  const forward = async (
    request: Request,
    body: ArrayBuffer | string | undefined,
  ) => {
    const url = new URL(request.url);
    // The body can differ from the request's, so fetch sets its length.
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    return await fetch(
      bypass(new URL(url.pathname + url.search, emulator.url), {
        method: request.method,
        headers,
        body,
        signal: request.signal,
      }),
    );
  };

  // A request that no test scripts waits for the rule lock, so a scripted
  // rule that the emulator matches by no field answers only its own request.
  const forwardDefault = async (
    request: Request,
    body: ArrayBuffer | string | undefined,
  ) => {
    const answered = ruleLock.then(async () => await forward(request, body));
    ruleLock = answered.then(
      () => undefined,
      () => undefined,
    );
    return await answered;
  };

  mswServer.use(
    http.all("https://ai-gateway.vercel.sh/*", async ({ request }) => {
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer();
      const messages =
        body && new URL(request.url).pathname.endsWith("/messages")
          ? (JSON.parse(new TextDecoder().decode(body)) as MessagesBody)
          : undefined;
      const answers = new URL(request.url).pathname.endsWith("/decision-model")
        ? decisions.shift()
        : undefined;
      if (answers) {
        const hold = decisionHolds.get(answers);
        if (hold) {
          hold.onRequest();
          holds.push(hold.release);
          await hold.until;
        }
        const decided = ruleLock.then(async () => {
          await setModelRules([
            {
              match: { task: "decision" },
              reply: [{ type: "decision", answers }],
            },
          ]);
          return await forward(request, body);
        });
        ruleLock = decided.then(
          () => undefined,
          () => undefined,
        );
        return await decided;
      }
      const bodyText = body ? new TextDecoder().decode(body) : "";
      const objectIndex = new URL(request.url).pathname.endsWith(
        "/language-model",
      )
        ? objects.findIndex(({ match }) => bodyText.includes(match))
        : -1;
      if (objectIndex >= 0) {
        const { value } = objects.splice(objectIndex, 1)[0]!;
        const answered = ruleLock.then(async () => {
          await setModelRules([
            { times: 1, reply: [{ type: "object", value }] },
          ]);
          return await forward(request, body);
        });
        ruleLock = answered.then(
          () => undefined,
          () => undefined,
        );
        return await answered;
      }
      if (new URL(request.url).pathname.endsWith("/transcription-model")) {
        const sent = JSON.parse(bodyText) as TranscriptionRequest;
        transcriptionRequests.push(sent);
        const answer = transcriptions.shift();
        if (!answer) return await forwardDefault(request, body);
        const transcribed = ruleLock.then(async () => {
          await setModelRules([
            {
              match: { task: "transcription" },
              times: 1,
              ...("text" in answer
                ? { reply: [{ type: "text", text: answer.text }] }
                : // AI Gateway passes on the provider's error with this type.
                  {
                    error: {
                      status: 400,
                      message: answer.error(sent),
                      type: "AI_APICallError",
                    },
                  }),
            },
          ]);
          return await forward(request, body);
        });
        ruleLock = transcribed.then(
          () => undefined,
          () => undefined,
        );
        return await transcribed;
      }
      if (messages?.model === VISION_MODEL) {
        visionPrompts.push(agentPrompt(messages));
        const summary = imageSummaries.shift();
        // A test that scripts no summary gets the emulator's default answer.
        if (summary === undefined) return await forwardDefault(request, body);
        const described = ruleLock.then(async () => {
          await setModelRules([
            { times: 1, reply: [{ type: "text", text: summary }] },
          ]);
          return await forward(request, body);
        });
        ruleLock = described.then(
          () => undefined,
          () => undefined,
        );
        return await described;
      }
      if (
        messages?.model !== AGENT_MODEL &&
        messages?.model !== REFUSAL_FALLBACK_MODEL &&
        messages?.model !== TEXT_ONLY_MODEL
      ) {
        return await forwardDefault(request, body);
      }

      // A warmup sends the agent's prefix again for one output token. No
      // script step answers it.
      if (messages.max_tokens === 1) {
        warmups.push(agentPrompt(messages));
        for (const resolve of warmupWaits.splice(0)) resolve();
        const warmed = ruleLock.then(async () => {
          await setModelRules([
            { times: 1, reply: [{ type: "text", text: "." }] },
          ]);
          return await forward(request, emulatorBody(body, messages));
        });
        ruleLock = warmed.then(
          () => undefined,
          () => undefined,
        );
        return await withCachedPrefix(await warmed, options.cachedPrefixTokens);
      }
      const prompt = agentPrompt(messages);
      prompts.push(prompt);
      sessions.push(request.headers.get("x-session-affinity"));
      const texts = messageTexts(prompt);
      const route = routes.find(
        ({ match, steps }) =>
          steps.length > 0 && texts.some((text) => text.includes(match)),
      );
      const step = (route?.steps ?? script).shift();
      if (!step) unexpected.push(`agent model request ${prompts.length}`);
      if (step?.lostWorker) {
        if (!options.loseWorker) throw new Error("No worker to lose");
        options.loseWorker(step.hold?.until);
        if (!step.hold) {
          // A dead worker sends nothing more, so its request ends only when
          // the test is over, and with no answer.
          await new Promise<void>((resolve) => lostRequests.push(resolve));
          return HttpResponse.error();
        }
      }
      if (step?.hold) {
        step.hold.onRequest();
        holds.push(step.hold.release);
        // A stopped Turn aborts its model request before the hold ends.
        const aborted = new Promise<void>((resolve) => {
          request.signal.addEventListener("abort", () => resolve());
        });
        await Promise.race([step.hold.until, aborted]);
        // The client is gone, so nothing reads an answer.
        if (request.signal.aborted) return HttpResponse.error();
      }
      const rule: ModelRule = !step
        ? { error: { status: 400, message: "No reply" } }
        : step.error
          ? { error: step.error }
          : {
              reply: replyEvents(step, prompt, prompts.length),
              ...(step.refusal ? { finish: "refusal" as const } : undefined),
              ...(step.cutOff ? { finish: "length" as const } : undefined),
            };
      const turn = ruleLock.then(async () => {
        await setModelRules([{ match: { model: messages.model }, ...rule }]);
        return await forward(request, emulatorBody(body, messages));
      });
      ruleLock = turn.then(
        () => undefined,
        () => undefined,
      );
      return await withCachedPrefix(await turn, options.cachedPrefixTokens);
    }),
  );
  return {
    /** Add steps that the agent model answers in order. */
    reply(...steps: Array<HeldReply | AgentStep | string>): void {
      script.push(
        ...steps.map((step) =>
          typeof step === "string"
            ? { text: step }
            : "step" in step
              ? step.step
              : step,
        ),
      );
    },
    /**
     * Add steps that the agent model answers in order to the requests whose
     * message text contains `match`. Other requests take `reply()`'s steps.
     */
    replyIn(match: string, ...steps: Array<AgentStep | string>): void {
      routes.push({
        match,
        steps: steps.map((step) =>
          typeof step === "string" ? { text: step } : step,
        ),
      });
    },
    /**
     * Answer the decision model's next requests in order, such as
     * `{ route: "stay_quiet" }`. Other requests get the emulator's defaults.
     */
    decide(...answers: Array<Record<string, unknown>>): void {
      decisions.push(...answers);
    },
    /**
     * Answer the decision model's next request with `answer` only after
     * `release()`. `requested` resolves when the request comes.
     */
    decideHeld(answer: Record<string, unknown>): Omit<HeldReply, "step"> {
      const { step, requested, release } = heldReply("");
      decisionHolds.set(answer, step.hold!);
      decisions.push(answer);
      return { requested, release };
    },
    /**
     * Answer the next structured model request whose body contains `match`,
     * such as a JSON schema property name, with `value`.
     */
    replyObject(match: string, value: unknown): void {
      objects.push({ match, value });
    },
    /** Add the summaries that the vision model answers, in order. */
    describeImages(...summaries: string[]): void {
      imageSummaries.push(...summaries);
    },
    /** What each vision model request sent, oldest first. */
    visionPrompts: (): readonly AgentPrompt[] => visionPrompts,
    /** Add the transcription model's next answers, in order. */
    transcribe(...answers: TranscriptionAnswer[]): void {
      transcriptions.push(...answers);
    },
    /** What each transcription model request sent, oldest first. */
    transcriptionRequests: (): readonly TranscriptionRequest[] =>
      transcriptionRequests,
    /** Send every held reply, so no request outlives the test. */
    releaseHeld: () => {
      for (const release of holds.splice(0)) release();
    },
    /** Fail the requests of dead workers, so their runs can end. */
    failLostRequests: () => {
      for (const fail of lostRequests.splice(0)) fail();
    },
    /** What each cache warmup request sent, oldest first. */
    warmupPrompts: (): readonly AgentPrompt[] => warmups,
    /** Resolves once a cache warmup request came. */
    warmedUp: () =>
      new Promise<void>((resolve) => {
        if (warmups.length > 0) resolve();
        else warmupWaits.push(resolve);
      }),
    /** How many requests the agent model got. */
    agentRequests: () => prompts.length,
    /** What each agent model request sent, oldest first. */
    agentPrompts: (): readonly AgentPrompt[] => prompts,
    /** The AI Gateway session of each agent model request, oldest first. */
    agentSessions: (): readonly (string | null)[] => sessions,
    /** Agent requests that had no step left, since the last call. */
    takeUnexpected: () => unexpected.splice(0),
  };
}
