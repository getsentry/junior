import { randomUUID } from "node:crypto";
import { engineQueue } from "@/core/engine-context";
import * as z from "zod";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { createQueueProvider } from "@/chat/queue/provider";
import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/queue/sign";
import * as Sentry from "@/chat/sentry";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { createWakeConsumer, publishWake } from "@/core/turn/wake";
import { loadConfig } from "@/config";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

const { port, previousApiUrl } = await vi.hoisted(async () => {
  const { createServer: createPortProbe } = await import("node:net");
  const probe = createPortProbe();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (!address || typeof address === "string") {
    throw new Error("No free port for the local queue server");
  }
  const previousApiUrl = process.env["JUNIOR_QUEUE_API_URL"];
  process.env["JUNIOR_QUEUE_API_URL"] = `http://127.0.0.1:${address.port}`;
  return { port: address.port, previousApiUrl };
});

const LEASE_MS = 60_000;
const CONSUMER_GROUP = "local";
const CALLBACK_URL = `http://app.localhost/api/queue/${TURN_WAKE_TOPIC}`;

type Run = {
  conversationId: string;
  metadata: QueueMessageMetadata;
  atMs: number;
};

let threadId: string;
let runs: Run[];
let server: LocalVercelQueueServer | undefined;
const spans: ReturnType<typeof Sentry.spanToJSON>[] = [];
let client: ReturnType<typeof Sentry.init>;

beforeAll(() => {
  client = Sentry.init({
    dsn: "https://public@example.com/1",
    tracesSampleRate: 1,
    defaultIntegrations: false,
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
  if (previousApiUrl === undefined) {
    delete process.env["JUNIOR_QUEUE_API_URL"];
  } else {
    process.env["JUNIOR_QUEUE_API_URL"] = previousApiUrl;
  }
});

beforeEach(() => {
  if (client) Sentry.setCurrentClient(client);
  threadId = `slack:C123:${randomUUID()}`;
  runs = [];
  spans.length = 0;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await stopConsumer();
});

const queueConfig = loadConfig({ env: process.env });
const queue = engineQueue(createQueueProvider(queueConfig), TURN_WAKE_TOPIC);
const engineCtx = {
  queue,
  queueSecret: queueConfig.secrets.juniorSecret,
  leaseMs: LEASE_MS,
  log: engineLogger,
  tracer: engineTracer,
};

const recordRun: Parameters<typeof createWakeConsumer>[1] = async (
  message,
  metadata,
) => {
  engineTracer.setActiveSpanAttributes({
    "app.turn.id": "turn_1",
    "app.turn.step_seq": 3,
  });
  runs.push({
    conversationId: message.conversationId,
    metadata,
    atMs: Date.now(),
  });
};
const turnWake = createWakeConsumer(engineCtx, recordRun);

async function startConsumer(consumer: QueueConsumer): Promise<void> {
  const callback = queue.createCallback(consumer);
  server = await startLocalVercelQueueServer({
    consumers: [
      {
        consumerGroup: CONSUMER_GROUP,
        topic: TURN_WAKE_TOPIC,
        url: CALLBACK_URL,
      },
    ],
    fetch: async (request) =>
      request.url === CALLBACK_URL
        ? callback(request)
        : new Response(null, { status: 404 }),
    maxLeaseSeconds: 1,
    port,
  });
}

async function stopConsumer(): Promise<void> {
  await server?.close();
  server = undefined;
}

const carriedPayloadSchema = z.looseObject({ conversationId: z.string() });

function thisThreadPayload(payload: unknown) {
  const parsed = carriedPayloadSchema.safeParse(payload);
  return parsed.success && parsed.data.conversationId === threadId
    ? parsed.data
    : undefined;
}

async function recordPayloads(): Promise<Record<string, unknown>[]> {
  const payloads: Record<string, unknown>[] = [];
  await startConsumer({
    ...turnWake,
    handler: async (payload) => {
      const carried = thisThreadPayload(payload);
      if (carried) {
        payloads.push(carried);
      }
    },
  });
  return payloads;
}

function runsOfThisThread(): Run[] {
  return runs.filter((run) => run.conversationId === threadId);
}

function spansOfThisThread(op: string) {
  return spans.filter(
    (span) =>
      span.attributes?.["sentry.op"] === op &&
      span.attributes["gen_ai.conversation.id"] === threadId,
  );
}

async function waitFor(check: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for queue delivery");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function publishFromRequest(
  options?: Parameters<typeof publishWake>[2],
): Promise<void> {
  return Sentry.startSpan({ name: "http.server", op: "http.server" }, () =>
    publishWake(engineCtx, threadId, options),
  );
}

describe("turn wake queue on the local Vercel Queues server", () => {
  it("sends a signed message with the Conversation id", async () => {
    const payloads = await recordPayloads();

    await publishFromRequest();
    await waitFor(() => payloads.length > 0);

    expect(payloads).toEqual([
      {
        conversationId: threadId,
        traceContext: { trace: expect.any(String) },
        signature: expect.any(String),
        signatureVersion: "v1",
        signedAtMs: expect.any(Number),
      },
    ]);
  });

  it("runs the wake in a new trace that links to the publisher", async () => {
    await startConsumer(turnWake);

    await publishFromRequest();
    await waitFor(() => spansOfThisThread("queue.process").length > 0);

    const [publish] = spansOfThisThread("queue.publish");
    const [processed] = spansOfThisThread("queue.process");
    expect(runsOfThisThread()).toEqual([
      expect.objectContaining({
        conversationId: threadId,
        metadata: expect.objectContaining({
          deliveryCount: 1,
          topicName: TURN_WAKE_TOPIC,
        }),
      }),
    ]);
    expect(publish).toMatchObject({
      attributes: expect.objectContaining({
        "messaging.destination.name": TURN_WAKE_TOPIC,
        "messaging.system": "vercel_queue",
        "messaging.message.id": expect.any(String),
        "messaging.message.body.size": expect.any(Number),
      }),
    });
    expect(processed?.trace_id).not.toBe(publish?.trace_id);
    expect(processed).toMatchObject({
      links: [
        expect.objectContaining({
          trace_id: publish?.trace_id,
          span_id: publish?.span_id,
        }),
      ],
      attributes: expect.objectContaining({
        "app.turn.id": "turn_1",
        "app.turn.step_seq": 3,
        "gen_ai.conversation.id": threadId,
        "messaging.destination.name": TURN_WAKE_TOPIC,
        "messaging.system": "vercel_queue",
        "messaging.message.id": publish?.attributes?.["messaging.message.id"],
        "messaging.message.retry.count": 0,
      }),
    });
  });

  it("holds a delayed message back", async () => {
    await startConsumer(turnWake);

    const sentAtMs = Date.now();
    await publishFromRequest({ delayMs: 1_500 });
    await waitFor(() => runsOfThisThread().length > 0);

    expect(runsOfThisThread()[0]!.atMs - sentAtMs).toBeGreaterThanOrEqual(
      1_900,
    );
  });

  it("drops a second send with the same idempotency key", async () => {
    await startConsumer(turnWake);

    const idempotencyKey = `${threadId}:1`;
    await publishFromRequest({ idempotencyKey });
    await publishFromRequest({ idempotencyKey });
    await waitFor(() => runsOfThisThread().length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(runsOfThisThread()).toHaveLength(1);
  });

  it("acknowledges a changed message without running it", async () => {
    const payloads = await recordPayloads();
    await publishFromRequest();
    await waitFor(() => payloads.length > 0);
    await stopConsumer();
    await startConsumer(turnWake);

    const otherConversationId = `slack:C123:${randomUUID()}`;
    await queue.send(TURN_WAKE_TOPIC, {
      ...payloads[0],
      conversationId: otherConversationId,
    });
    await queue.send(TURN_WAKE_TOPIC, payloads[0]);
    await waitFor(() => runsOfThisThread().length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(
      runs.filter((run) => run.conversationId === otherConversationId),
    ).toEqual([]);
    expect(runsOfThisThread()).toHaveLength(1);
  });

  it("retries a message that it cannot check, and runs it once it can", async () => {
    const unchecked = createWakeConsumer(
      { ...engineCtx, queueSecret: undefined },
      recordRun,
    );
    await startConsumer({
      ...turnWake,
      handler: (payload, metadata) => {
        if (thisThreadPayload(payload) && metadata.deliveryCount === 1) {
          return unchecked.handler(payload, metadata);
        }
        return turnWake.handler(payload, metadata);
      },
    });
    await publishFromRequest();

    await waitFor(() => runsOfThisThread().length > 0);

    expect(runsOfThisThread()).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ deliveryCount: 2 }),
      }),
    ]);
  });

  it("acknowledges an expired message without running it", async () => {
    const payloads = await recordPayloads();
    await publishFromRequest();
    await waitFor(() => payloads.length > 0);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + QUEUE_SIGNATURE_MAX_AGE_MS + 1);
    await expect(
      turnWake.handler(payloads[0], {
        consumerGroup: CONSUMER_GROUP,
        createdAt: new Date(),
        deliveryCount: 1,
        messageId: "expired",
        topicName: TURN_WAKE_TOPIC,
      }),
    ).resolves.toBeUndefined();

    expect(runsOfThisThread()).toEqual([]);
  });
});
