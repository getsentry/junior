import type { Emulator } from "emulate";
import { bypass, http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { setModelRules, type ModelRule } from "./ai-emulator";
import { startAiEmulator } from "./ai-emulator-server";

export const AGENT_MODEL = "anthropic/claude-opus-5.5";
export const REFUSAL_FALLBACK_MODEL = "openai/gpt-6-astra";
export const TEXT_ONLY_MODEL = "deepseek/deepseek-v4-pro";

export interface TranscriptionRequest {
  audio: string;
  providerOptions: { elevenlabs: { diarize: boolean; sourceUrl: string } };
}

export type TranscriptionAnswer =
  | { text: string }
  | { error: (request: TranscriptionRequest) => string };

export const VISION_MODEL = "openai/gpt-5.6-sol";
const EMBEDDING_DIMENSIONS = 1536;

let gatewayEmulator: Promise<Emulator> | undefined;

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

export async function routeEmbeddings(): Promise<string[][]> {
  const emulator = await startGatewayEmulator();
  const calls: string[][] = [];
  mswServer.use(
    http.post(
      "https://ai-gateway.vercel.sh/v4/ai/embedding-model",
      async ({ request }) => {
        const body = await request.text();
        calls.push((JSON.parse(body) as { values: string[] }).values);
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

export interface AgentPrompt {
  system: string;
  systemBlocks: string[];
  messages: Array<{
    role: string;
    content: string | Array<Record<string, unknown>>;
  }>;
  tools: Array<{ name: string; description?: string; input_schema?: unknown }>;
  effort: string | undefined;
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
  const systemBlocks =
    typeof body.system === "string"
      ? [body.system]
      : (body.system ?? []).map((block) => block.text ?? "");
  return {
    system: systemBlocks.join("\n"),
    systemBlocks,
    messages: body.messages ?? [],
    tools: body.tools ?? [],
    effort: body.output_config?.effort,
    model: body.model,
  };
}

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

export function messageTexts(prompt: AgentPrompt): string[] {
  return prompt.messages.flatMap((message) =>
    typeof message.content === "string"
      ? [message.content]
      : message.content.flatMap((block) =>
          typeof block["text"] === "string" ? [block["text"]] : [],
        ),
  );
}

export interface AgentStep {
  text: string | ((prompt: AgentPrompt) => string);
  reasoning?: string;
  toolCalls?: Array<{
    name: string;
    arguments:
      | Record<string, unknown>
      | ((prompt: AgentPrompt) => Record<string, unknown>);
    id?: string;
  }>;
  error?: { status: number; message: string };
  hold?: { onRequest(): void; release(): void; until: Promise<void> };
  lostWorker?: true;
  refusal?: true;
  cutOff?: true;
}

export const LOST_WORKER: AgentStep = { text: "", lostWorker: true };

export interface HeldReply {
  step: AgentStep;
  requested: Promise<void>;
  release(): void;
}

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
    ...(step.reasoning
      ? [{ type: "reasoning" as const, text: step.reasoning }]
      : []),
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

export async function installGateway(
  options: {
    loseWorker?: (returns?: Promise<void>) => void;
    cachedPrefixTokens?: number;
  } = {},
) {
  const emulator = await startGatewayEmulator();
  const script: AgentStep[] = [];
  const routes: Array<{ match: string; steps: AgentStep[] }> = [];
  const holds: Array<() => void> = [];
  const lostRequests: Array<() => void> = [];
  const decisions: Array<Record<string, unknown>> = [];
  const decisionHolds = new Map<
    Record<string, unknown>,
    NonNullable<AgentStep["hold"]>
  >();
  const objects: Array<{ match: string; value: unknown }> = [];
  const objectRequests: string[] = [];
  const prompts: AgentPrompt[] = [];
  let lastPromptAtMs = 0;
  const imageSummaries: string[] = [];
  const visionPrompts: AgentPrompt[] = [];
  const transcriptions: TranscriptionAnswer[] = [];
  const transcriptionRequests: TranscriptionRequest[] = [];
  const sessions: Array<string | null> = [];
  const unexpected: string[] = [];
  const warmups: AgentPrompt[] = [];
  const warmupWaits: Array<() => void> = [];
  let ruleLock = Promise.resolve();

  const forward = async (
    request: Request,
    body: ArrayBuffer | string | undefined,
  ) => {
    const url = new URL(request.url);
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
        objectRequests.push(bodyText);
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
                : {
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
      lastPromptAtMs = Date.now();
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
          await new Promise<void>((resolve) => lostRequests.push(resolve));
          return HttpResponse.error();
        }
      }
      if (step?.hold) {
        step.hold.onRequest();
        holds.push(step.hold.release);
        const aborted = new Promise<void>((resolve) => {
          request.signal.addEventListener("abort", () => resolve());
        });
        await Promise.race([step.hold.until, aborted]);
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
    replyIn(match: string, ...steps: Array<AgentStep | string>): void {
      routes.push({
        match,
        steps: steps.map((step) =>
          typeof step === "string" ? { text: step } : step,
        ),
      });
    },
    decide(...answers: Array<Record<string, unknown>>): void {
      decisions.push(...answers);
    },
    decideHeld(answer: Record<string, unknown>): Omit<HeldReply, "step"> {
      const { step, requested, release } = heldReply("");
      decisionHolds.set(answer, step.hold!);
      decisions.push(answer);
      return { requested, release };
    },
    replyObject(match: string, value: unknown): void {
      objects.push({ match, value });
    },
    objectRequests: (): readonly string[] => objectRequests,
    describeImages(...summaries: string[]): void {
      imageSummaries.push(...summaries);
    },
    visionPrompts: (): readonly AgentPrompt[] => visionPrompts,
    transcribe(...answers: TranscriptionAnswer[]): void {
      transcriptions.push(...answers);
    },
    transcriptionRequests: (): readonly TranscriptionRequest[] =>
      transcriptionRequests,
    releaseHeld: () => {
      for (const release of holds.splice(0)) release();
    },
    failLostRequests: () => {
      for (const fail of lostRequests.splice(0)) fail();
    },
    warmupPrompts: (): readonly AgentPrompt[] => warmups,
    warmedUp: () =>
      new Promise<void>((resolve) => {
        if (warmups.length > 0) resolve();
        else warmupWaits.push(resolve);
      }),
    agentRequests: () => prompts.length,
    agentPrompts: (): readonly AgentPrompt[] => prompts,
    lastPromptAtMs: (): number => lastPromptAtMs,
    agentSessions: (): readonly (string | null)[] => sessions,
    takeUnexpected: () => unexpected.splice(0),
  };
}
