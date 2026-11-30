import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageMetadata, QueueClient } from "@vercel/queue";
import { PLUGIN_TASK_QUEUE_TOPIC } from "@/chat/queue/topics";
import {
  createVercelPluginTaskCallback,
  pluginTaskId,
  createVercelPluginTaskSender,
  signPluginTaskQueueMessage,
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
import { useConfig } from "../fixtures/config";
import { useAppContext } from "../fixtures/app-context";

useAppContext();

// Mock the SDK once for the file and import statically. Per-test
// `vi.doMock` needs `vi.resetModules`, and then a parallel import can load
// the real SDK.
const mocks = vi.hoisted(() => {
  const send = vi.fn(
    async (
      _topic: string,
      _message: Record<string, unknown>,
      _options?: { idempotencyKey?: string; retentionSeconds: number },
    ) => ({ messageId: "msg_1" }),
  );
  const handleCallback = vi.fn<QueueClient["handleCallback"]>();
  class DuplicateMessageError extends Error {}
  return {
    DuplicateMessageError,
    send,
    queueClient: { handleCallback, send },
    handleCallback,
    processPluginTask: vi.fn(async (_message: unknown) => undefined),
    processWorkspaceSnapshotJob: vi.fn(
      async (_app: unknown, _message: unknown) => undefined,
    ),
  };
});

vi.mock("@vercel/queue", () => ({
  DuplicateMessageError: mocks.DuplicateMessageError,
  QueueClient: vi.fn(function QueueClientMock() {
    return mocks.queueClient;
  }),
}));
vi.mock("@/chat/plugins/task-runner", () => ({
  processPluginTask: mocks.processPluginTask,
}));
vi.mock("@/chat/sandbox/snapshot/job-runner", () => ({
  processWorkspaceSnapshotJob: mocks.processWorkspaceSnapshotJob,
}));

const originalJuniorSecret = process.env["JUNIOR_SECRET"];
const originalConversationWorkEnabled =
  process.env["JUNIOR_CONVERSATION_WORK_ENABLED"];

afterEach(() => {
  vi.clearAllMocks();
  if (originalJuniorSecret === undefined) {
    delete process.env["JUNIOR_SECRET"];
  } else {
    process.env["JUNIOR_SECRET"] = originalJuniorSecret;
  }
  if (originalConversationWorkEnabled === undefined) {
    delete process.env["JUNIOR_CONVERSATION_WORK_ENABLED"];
  } else {
    process.env["JUNIOR_CONVERSATION_WORK_ENABLED"] =
      originalConversationWorkEnabled;
  }
});

function queueMetadata(overrides: Partial<MessageMetadata> = {}) {
  return {
    consumerGroup: "consumer",
    createdAt: new Date(1_000),
    deliveryCount: 1,
    expiresAt: new Date(2_000),
    messageId: "msg_1",
    region: "iad1",
    topicName: "topic",
    ...overrides,
  } satisfies MessageMetadata;
}

/** Return the handler and retry hook passed to the client's last `handleCallback`. */
function lastPushCallback() {
  const call = mocks.handleCallback.mock.lastCall;
  const handler = call?.[0];
  const retry = call?.[1]?.retry;
  if (!handler || !retry) {
    throw new Error("Expected a queue handler and retry hook");
  }
  return { handler, retry };
}

describe("Vercel queue provider", () => {
  it("sends a key over 256 characters as its start and a stable hash", async () => {
    const send = (idempotencyKey: string) =>
      getAppContext().queue.send("topic", {}, { idempotencyKey });
    const sentKey = () => mocks.send.mock.lastCall?.[2]?.idempotencyKey;
    const longKey = `duplicate:${"a".repeat(260)}`;

    await send(longKey);
    const first = sentKey();
    await send(longKey);
    expect(sentKey()).toBe(first);
    expect(first).toHaveLength(256);
    expect(first?.startsWith(longKey.slice(0, 191))).toBe(true);

    await send(`${longKey}b`);
    expect(sentKey()).not.toBe(first);

    const maxKey = "k".repeat(256);
    await send(maxKey);
    expect(sentKey()).toBe(maxKey);
  });

  it("treats a duplicate idempotency key as sent, and throws other errors", async () => {
    const send = () =>
      getAppContext().queue.send("topic", {}, { idempotencyKey: "wake:a:b" });
    mocks.send.mockRejectedValueOnce(
      new mocks.DuplicateMessageError("Duplicate idempotency key"),
    );
    await expect(send()).resolves.toEqual({});

    mocks.send.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(send()).rejects.toThrow("queue unavailable");
  });
});

describe("Workspace snapshot Vercel queue integration", () => {
  it("runs only messages signed by the snapshot queue sender", async () => {
    const routeHandler = vi.fn(async () => new Response());
    mocks.handleCallback.mockReturnValueOnce(routeHandler);

    const app = getAppContext();
    expect(createVercelWorkspaceSnapshotJobCallback(app)).toBe(routeHandler);
    const { handler, retry } = lastPushCallback();
    const metadata = queueMetadata({
      consumerGroup: "workspace-snapshots",
      messageId: "msg_snapshot",
      topicName: "junior_workspace_snapshots",
    });
    const message = {
      workspaceId: "11111111-1111-4111-8111-111111111111",
      profileHash: "profile-hash",
    };

    await expect(handler(message, metadata)).resolves.toBeUndefined();
    expect(mocks.processWorkspaceSnapshotJob).not.toHaveBeenCalled();

    useConfig(getAppContext(), {
      secrets: { juniorSecret: "workspace-snapshot-secret" },
    });
    await sendWorkspaceSnapshotJob(app, message);
    const signedMessage = mocks.send.mock.lastCall?.[1];
    if (!signedMessage) throw new Error("Expected signed queue message");
    await expect(handler(signedMessage, metadata)).resolves.toBeUndefined();
    expect(mocks.processWorkspaceSnapshotJob).toHaveBeenCalledWith(
      app,
      message,
    );

    await expect(
      handler({ ...signedMessage, profileHash: "tampered" }, metadata),
    ).resolves.toBeUndefined();
    expect(mocks.processWorkspaceSnapshotJob).toHaveBeenCalledTimes(1);

    await sendNextWorkspaceSnapshotJob(app, message);
    expect(mocks.send).toHaveBeenLastCalledWith(
      "junior_workspace_snapshots",
      expect.objectContaining(message),
      { retentionSeconds: 3_600 },
    );

    expect(retry(new Error("build failed"), metadata)).toBeUndefined();
    expect(
      retry(new Error("build failed"), { ...metadata, deliveryCount: 5 }),
    ).toBeUndefined();
  });
});

describe("plugin task Vercel queue integration", () => {
  it("passes parsed plugin task payloads through the Vercel callback", async () => {
    const routeHandler = vi.fn(async () => new Response());
    mocks.handleCallback.mockReturnValueOnce(routeHandler);

    const app = getAppContext();
    expect(createVercelPluginTaskCallback({ app })).toBe(routeHandler);
    const { handler, retry } = lastPushCallback();
    const metadata = queueMetadata();

    await expect(
      handler({ malformed: true }, metadata),
    ).resolves.toBeUndefined();
    expect(mocks.processPluginTask).not.toHaveBeenCalled();

    const message = {
      name: "extractMemories",
      params: {
        conversationId: "local:test:plugin-callback",
        sessionId: "turn-1",
      },
      plugin: "memory",
    };
    await expect(handler(message, metadata)).resolves.toBeUndefined();
    expect(mocks.processPluginTask).not.toHaveBeenCalled();

    useConfig(getAppContext(), {
      secrets: { juniorSecret: "plugin-task-secret" },
    });
    const signedMessage = signPluginTaskQueueMessage(app, message);
    await expect(handler(signedMessage, metadata)).resolves.toBeUndefined();
    expect(mocks.processPluginTask).toHaveBeenCalledWith(message, {
      app,
      deliveryCount: 1,
    });

    await expect(
      handler({ ...signedMessage, unexpected: true }, metadata),
    ).resolves.toBeUndefined();
    expect(mocks.processPluginTask).toHaveBeenCalledTimes(1);

    mocks.processPluginTask.mockRejectedValueOnce(new Error("task failed"));
    await expect(handler(signedMessage, metadata)).rejects.toThrow(
      "task failed",
    );
    expect(
      retry(new Error("still failing"), { ...metadata, deliveryCount: 5 }),
    ).toEqual({ acknowledge: true });
  });

  it("sends plugin task messages with the derived idempotency key", async () => {
    useConfig(getAppContext(), {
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

    await createVercelPluginTaskSender(getAppContext())(message);

    expect(mocks.send).toHaveBeenCalledWith(
      PLUGIN_TASK_QUEUE_TOPIC,
      {
        ...message,
        signedAtMs: expect.any(Number),
        signatureVersion: "v1",
        signature: expect.any(String),
      },
      {
        idempotencyKey: pluginTaskId(message),
        retentionSeconds: 3600,
      },
    );
  });
});

describe("conversation work Vercel queue integration", () => {
  it("creates the push callback with the Queue SDK", () => {
    const routeHandler = vi.fn(async () => new Response());
    mocks.handleCallback.mockReturnValueOnce(routeHandler);

    expect(
      createVercelConversationWorkCallback(getAppContext(), {
        run: vi.fn(),
        visibilityTimeoutSeconds: 45,
      }),
    ).toBe(routeHandler);
    expect(mocks.handleCallback).toHaveBeenCalledWith(expect.any(Function), {
      retry: expect.any(Function),
      visibilityTimeoutSeconds: 45,
    });
  });

  it("acks disabled conversation work before sign checks", async () => {
    useConfig(
      getAppContext(),
      {},
      { JUNIOR_CONVERSATION_WORK_ENABLED: "false", JUNIOR_SECRET: undefined },
    );
    const run = vi.fn();
    createVercelConversationWorkCallback(getAppContext(), { run });
    const { handler } = lastPushCallback();

    await expect(
      handler(
        {
          schemaVersion: 2,
          conversationId: "slack:C123:1712345.0001",
          signature: "signature",
          signatureVersion: "v2",
          signedAtMs: 1_000,
        },
        queueMetadata({ deliveryCount: 3 }),
      ),
    ).resolves.toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Turn wake Vercel queue integration", () => {
  it("uses the app's max duration in the visibility timeout", async () => {
    // createApp installs the host's max duration after this module loads.
    useConfig(getAppContext(), { functionMaxDurationSeconds: 600 });

    const chatConfig = getAppContext().config;
    const engineCtx = createEngineContext(getAppContext());
    engineCtx.queue.createCallback(
      await turnWakeConsumer(engineCtx, {
        app: getAppContext(),
        client: createGatewayModelClient(getAppContext()),
        bot: chatConfig.bot,
        tools: () => Promise.resolve({ definitions: [], close: () => {} }),
      }),
    );

    expect(mocks.handleCallback).toHaveBeenCalledWith(expect.any(Function), {
      retry: expect.any(Function),
      visibilityTimeoutSeconds: 630,
    });
  });
});
