import { http, HttpResponse, passthrough } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import {
  PLUGIN_TASK_QUEUE_TOPIC,
  WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
} from "@/chat/queue/topics";
import {
  pluginTaskId,
  createVercelPluginTaskSender,
} from "@/chat/plugins/task-queue";
import { createVercelWorkspaceSnapshotJobCallback } from "@/chat/sandbox/snapshot/job-callback";
import {
  sendNextWorkspaceSnapshotJob,
  sendWorkspaceSnapshotJob,
} from "@/chat/sandbox/snapshot/job-queue";
import { createVercelConversationWorkCallback } from "@/chat/task-execution/vercel-callback";
import {
  createGatewayModelClient,
  turnWakeConsumer,
} from "@/turn-steps/consumer";
import { createEngineContext } from "@/turn-steps/engine-context";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import type { ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { useConfig } from "../fixtures/config";
import { useAppContext } from "../fixtures/app-context";
import { freeLocalPort } from "../fixtures/local-port";
import { mswServer } from "../msw/server";
import { createRecordingDelivery } from "../fixtures/recording-delivery";

// Each test starts its own local queue server on this port.
const port = await freeLocalPort();
const QUEUE_API_URL = `http://127.0.0.1:${port}`;
const testApp = useAppContext({
  options: { queue: { apiUrl: QUEUE_API_URL } },
});

let server: LocalVercelQueueServer | undefined;

/** The test app with `options` over its config, on the local queue server. */
function configure(options: ConfigInput, env: Env = {}): AppContext {
  return useConfig(
    testApp(),
    { ...options, queue: { apiUrl: QUEUE_API_URL } },
    env,
  );
}

afterEach(async () => {
  await server?.close();
  server = undefined;
});

interface SentMessage {
  topic: string;
  body: unknown;
  idempotencyKey: string | null;
  retentionSeconds: string | null;
}

/**
 * Record what the app sends to the queue server, and pass each request on:
 * each message, each receive's lease, and each acknowledgement.
 */
function recordQueueRequests() {
  const sent: SentMessage[] = [];
  const leaseSeconds: string[] = [];
  let acks = 0;
  const path = (request: Request) =>
    new URL(request.url).pathname.replace("/api/v3/topic/", "").split("/");
  mswServer.use(
    http.post(`${QUEUE_API_URL}/api/v3/topic/*`, async ({ request }) => {
      const parts = path(request);
      if (parts.length === 1) {
        sent.push({
          topic: decodeURIComponent(parts[0]!),
          body: await request.clone().json(),
          idempotencyKey: request.headers.get("vqs-idempotency-key"),
          retentionSeconds: request.headers.get("vqs-retention-seconds"),
        });
      } else if (parts[3] === "id") {
        leaseSeconds.push(
          request.headers.get("vqs-visibility-timeout-seconds") ?? "",
        );
      }
      return passthrough();
    }),
    http.delete(`${QUEUE_API_URL}/api/v3/topic/*`, () => {
      acks += 1;
      return passthrough();
    }),
  );
  return { sent, leaseSeconds, acks: () => acks };
}

/** Push each message of `topic` to `callback`, as the app routes it. */
async function deliver(
  topic: string,
  consumerGroup: string,
  callback: (request: Request) => Promise<Response>,
) {
  const url = `http://app.localhost/api/queue/${topic}`;
  server = await startLocalVercelQueueServer({
    consumers: [{ consumerGroup, topic, url }],
    fetch: async (request) =>
      request.url === url
        ? await callback(request)
        : new Response(null, { status: 404 }),
    // The SDK leases each message for at least 30 seconds.
    maxLeaseSeconds: 1,
    port,
  });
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

describe("Vercel queue provider", () => {
  it("sends a key over 256 characters as its start and a stable hash", async () => {
    server = await startLocalVercelQueueServer({ consumers: [], port });
    const requests = recordQueueRequests();
    const send = (idempotencyKey: string) =>
      testApp().queue.send("topic", {}, { idempotencyKey });
    const sentKey = () => requests.sent.at(-1)?.idempotencyKey;
    const longKey = `duplicate:${"a".repeat(260)}`;

    await send(longKey);
    const firstKey = sentKey();
    await send(longKey);
    expect(sentKey()).toBe(firstKey);
    expect(firstKey).toHaveLength(256);
    expect(firstKey?.startsWith(longKey.slice(0, 191))).toBe(true);

    await send(`${longKey}b`);
    expect(sentKey()).not.toBe(firstKey);

    const maxKey = "k".repeat(256);
    await send(maxKey);
    expect(sentKey()).toBe(maxKey);
  });

  it("treats a duplicate idempotency key as sent, and throws other errors", async () => {
    const responses = [
      new HttpResponse("Duplicate idempotency key", { status: 409 }),
      new HttpResponse("queue unavailable", { status: 500 }),
    ];
    mswServer.use(
      http.post(`${QUEUE_API_URL}/api/v3/topic/topic`, () => responses.shift()),
    );
    const send = () =>
      testApp().queue.send("topic", {}, { idempotencyKey: "wake:a:b" });

    await expect(send()).resolves.toEqual({});
    await expect(send()).rejects.toThrow("queue unavailable");
  });
});

describe("Workspace snapshot Vercel queue integration", () => {
  it("runs only messages signed by the snapshot queue sender", async () => {
    const requests = recordQueueRequests();
    const runs: unknown[] = [];
    let app: AppContext = testApp();
    await deliver(
      WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
      "workspace-snapshots",
      (request) =>
        createVercelWorkspaceSnapshotJobCallback(app, async (message) => {
          runs.push(message);
        })(request),
    );
    const message = {
      workspaceId: "11111111-1111-4111-8111-111111111111",
      profileHash: "profile-hash",
    };

    // An unsigned message is acknowledged without a run.
    await app.queue.send(WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC, message);
    await waitFor(() => requests.acks() === 1);
    expect(runs).toEqual([]);

    app = configure({
      secrets: { juniorSecret: "workspace-snapshot-secret" },
    });
    await sendWorkspaceSnapshotJob(app, message);
    await waitFor(() => runs.length === 1);
    expect(runs).toEqual([message]);
    const signedMessage = requests.sent.at(-1)?.body as Record<string, unknown>;

    await app.queue.send(WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC, {
      ...signedMessage,
      profileHash: "tampered",
    });
    await waitFor(() => requests.acks() === 3);
    expect(runs).toHaveLength(1);

    await sendNextWorkspaceSnapshotJob(app, message);
    expect(requests.sent.at(-1)).toEqual({
      topic: WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
      body: expect.objectContaining(message),
      idempotencyKey: null,
      retentionSeconds: "3600",
    });
    await waitFor(() => runs.length === 2);
  });

  it("keeps retrying a failed snapshot build past five deliveries", async () => {
    const app = configure({
      secrets: { juniorSecret: "workspace-snapshot-secret" },
    });
    let runs = 0;
    await deliver(
      WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
      "workspace-snapshots",
      createVercelWorkspaceSnapshotJobCallback(app, async () => {
        runs += 1;
        throw new Error("build failed");
      }),
    );

    await sendWorkspaceSnapshotJob(app, {
      workspaceId: "11111111-1111-4111-8111-111111111111",
      profileHash: "profile-hash",
    });

    // The sixth delivery shows that the fifth failure did not drop the job.
    await waitFor(() => runs === 6, 15_000);
  }, 20_000);
});

describe("plugin task Vercel queue integration", () => {
  it("sends plugin task messages with the derived idempotency key", async () => {
    server = await startLocalVercelQueueServer({ consumers: [], port });
    const requests = recordQueueRequests();
    const configured = configure({
      secrets: { juniorSecret: "plugin-task-secret" },
    });
    const message = {
      name: "extractMemories",
      params: {
        conversationId: "local:test:plugin-send",
        sessionId: "turn-1",
      },
      plugin: "memory",
    };

    await createVercelPluginTaskSender(configured)(message);

    expect(requests.sent).toEqual([
      {
        topic: PLUGIN_TASK_QUEUE_TOPIC,
        body: {
          ...message,
          signedAtMs: expect.any(Number),
          signatureVersion: "v1",
          signature: expect.any(String),
        },
        idempotencyKey: pluginTaskId(message),
        retentionSeconds: "3600",
      },
    ]);
  });
});

describe("conversation work Vercel queue integration", () => {
  it("leases each message for the consumer's visibility timeout", async () => {
    const requests = recordQueueRequests();
    const app = testApp();
    await deliver(
      "junior_test_conversation_work",
      "conversation-work",
      createVercelConversationWorkCallback(app, {
        run: vi.fn(),
        visibilityTimeoutSeconds: 45,
      }),
    );

    await app.queue.send("junior_test_conversation_work", {});

    await waitFor(() => requests.acks() === 1);
    expect(requests.leaseSeconds).toEqual(["45"]);
  });

  it("acks disabled conversation work before sign checks", async () => {
    const requests = recordQueueRequests();
    const configured = configure(
      {},
      { JUNIOR_CONVERSATION_WORK_ENABLED: "false", JUNIOR_SECRET: undefined },
    );
    const run = vi.fn();
    await deliver(
      "junior_test_conversation_work",
      "conversation-work",
      createVercelConversationWorkCallback(configured, { run }),
    );

    // Without a secret, the sign check would retry this message.
    await configured.queue.send("junior_test_conversation_work", {
      schemaVersion: 2,
      conversationId: "slack:C123:1712345.0001",
      signature: "signature",
      signatureVersion: "v2",
      signedAtMs: 1_000,
    });

    await waitFor(() => requests.acks() === 1);
    expect(requests.leaseSeconds).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Turn wake Vercel queue integration", () => {
  it("uses the app's max duration in the visibility timeout", async () => {
    const requests = recordQueueRequests();
    // createApp installs the host's max duration after this module loads.
    const configured = configure({ functionMaxDurationSeconds: 600 });
    const engineCtx = createEngineContext(configured);
    const callback = engineCtx.queue.createCallback(
      await turnWakeConsumer(engineCtx, {
        app: configured,
        client: (wrapSend) => createGatewayModelClient(configured, wrapSend),
        bot: configured.config.bot,
        delivery: createRecordingDelivery().delivery,
        compat__mainWorkQueue: createVercelConversationWorkQueue(configured),
        tools: (_turn, _inputs, _wake, client) =>
          Promise.resolve({
            client,
            definitions: [],
            onSilentEnd: () => Promise.resolve([]),
            waitBeforeRequest: () => Promise.resolve(undefined),
            afterReply: () => Promise.resolve([]),
            close: () => {},
          }),
      }),
    );
    await deliver("junior_test_turn_wake", "turn-wake", callback);

    await configured.queue.send("junior_test_turn_wake", {});

    await waitFor(() => requests.leaseSeconds.length === 1);
    expect(requests.leaseSeconds).toEqual(["630"]);
  });
});
