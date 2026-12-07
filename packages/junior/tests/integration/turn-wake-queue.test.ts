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
import type {
  QueueConsumer,
  QueueMessageMetadata,
} from "@/core/queue-provider";
import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/core/queue-sign";
import * as Sentry from "@/chat/sentry";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { createWakeConsumer, publishWake } from "@/core/turn/wake";
import { loadConfig } from "@/config";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

// Chat config reads the queue API URL when it loads, so pick the port first.
// Each test starts its own local Vercel Queues server on this port.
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

// The topic is fixed, so each test uses its own Conversation id and reads
// only the runs of that id. A message left by another test or run does not
// count.
let conversationId: string;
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
  // Later test files in this worker read chat config again.
  if (previousApiUrl === undefined) {
    delete process.env["JUNIOR_QUEUE_API_URL"];
  } else {
    process.env["JUNIOR_QUEUE_API_URL"] = previousApiUrl;
  }
});

// An earlier file in the worker can end with a span still active. Its
// scope does not have this client, so bind the client to each test.
beforeEach(() => {
  if (client) Sentry.setCurrentClient(client);
  conversationId = `slack:C123:${randomUUID()}`;
  runs = [];
  spans.length = 0;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await stopConsumer();
});

// The queue and lease parts of the engine context. The consumer only records
// its runs, so it needs no database.
const queueConfig = loadConfig({ env: process.env });
const queue = engineQueue(createQueueProvider(queueConfig), TURN_WAKE_TOPIC);
const engineCtx = {
  queue,
  queueSecret: queueConfig.secrets.juniorSecret,
  leaseMs: LEASE_MS,
  log: engineLogger,
  tracer: engineTracer,
};

/** A wake runner that only records its runs. */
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

/**
 * Start a local queue server that pushes each wake to the
 * consumer's callback, the way the app routes it. The SDK leases each message
 * for at least 30 seconds, so the server cuts leases to 1 second to redeliver
 * sooner.
 */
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

/** Returns the payload when it is a wake of this test's Conversation. */
function thisConversationPayload(payload: unknown) {
  const parsed = carriedPayloadSchema.safeParse(payload);
  return parsed.success && parsed.data.conversationId === conversationId
    ? parsed.data
    : undefined;
}

/** Records the payload of each wake of this test's Conversation. */
async function recordPayloads(): Promise<Record<string, unknown>[]> {
  const payloads: Record<string, unknown>[] = [];
  await startConsumer({
    ...turnWake,
    handler: async (payload) => {
      const carried = thisConversationPayload(payload);
      if (carried) {
        payloads.push(carried);
      }
    },
  });
  return payloads;
}

function runsOfThisConversation(): Run[] {
  return runs.filter((run) => run.conversationId === conversationId);
}

function spansOfThisConversation(op: string) {
  return spans.filter(
    (span) =>
      span.attributes?.["sentry.op"] === op &&
      span.attributes["gen_ai.conversation.id"] === conversationId,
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
    publishWake(engineCtx, conversationId, options),
  );
}

describe("turn wake queue on the local Vercel Queues server", () => {
  it("sends a signed message with the Conversation id", async () => {
    const payloads = await recordPayloads();

    await publishFromRequest();
    await waitFor(() => payloads.length > 0);

    expect(payloads).toEqual([
      {
        conversationId,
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
    await waitFor(() => spansOfThisConversation("queue.process").length > 0);

    const [publish] = spansOfThisConversation("queue.publish");
    const [processed] = spansOfThisConversation("queue.process");
    expect(runsOfThisConversation()).toEqual([
      expect.objectContaining({
        conversationId,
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
        "gen_ai.conversation.id": conversationId,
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
    await waitFor(() => runsOfThisConversation().length > 0);

    // The queue counts delays in whole seconds, so 1.5 s becomes 2 s.
    expect(runsOfThisConversation()[0]!.atMs - sentAtMs).toBeGreaterThanOrEqual(
      1_900,
    );
  });

  it("drops a second send with the same idempotency key", async () => {
    await startConsumer(turnWake);

    const idempotencyKey = `${conversationId}:1`;
    await publishFromRequest({ idempotencyKey });
    await publishFromRequest({ idempotencyKey });
    await waitFor(() => runsOfThisConversation().length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(runsOfThisConversation()).toHaveLength(1);
  });

  it("acknowledges a changed message without running it", async () => {
    const payloads = await recordPayloads();
    await publishFromRequest();
    await waitFor(() => payloads.length > 0);
    await stopConsumer();
    await startConsumer(turnWake);

    // Change the signed Conversation id, then send the real message after it.
    const otherConversationId = `slack:C123:${randomUUID()}`;
    await queue.send(TURN_WAKE_TOPIC, {
      ...payloads[0],
      conversationId: otherConversationId,
    });
    await queue.send(TURN_WAKE_TOPIC, payloads[0]);
    await waitFor(() => runsOfThisConversation().length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(
      runs.filter((run) => run.conversationId === otherConversationId),
    ).toEqual([]);
    expect(runsOfThisConversation()).toHaveLength(1);
  });

  it("retries a message that it cannot check, and runs it once it can", async () => {
    // A consumer without the secret cannot check a message.
    const unchecked = createWakeConsumer(
      { ...engineCtx, queueSecret: undefined },
      recordRun,
    );
    await startConsumer({
      ...turnWake,
      handler: (payload, metadata) => {
        if (thisConversationPayload(payload) && metadata.deliveryCount === 1) {
          return unchecked.handler(payload, metadata);
        }
        return turnWake.handler(payload, metadata);
      },
    });
    await publishFromRequest();

    await waitFor(() => runsOfThisConversation().length > 0);

    expect(runsOfThisConversation()).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ deliveryCount: 2 }),
      }),
    ]);
  });

  // A queue server cannot run under a fake clock, so this case calls the
  // consumer's handler with a message that the queue really carried.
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

    expect(runsOfThisConversation()).toEqual([]);
  });
});
