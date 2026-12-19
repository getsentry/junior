import { getRegistrations } from "@/chat/plugins/hooks/registry";
import { http, passthrough } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { queueCallbackRoutes } from "@/build/queue-routes";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import type { Env } from "@/config/fields";
import { publishWake } from "@/core/turn/wake";
import { JUNIOR_TURN_WAKE_CALLBACK_ROUTE } from "@/deployment";
import {
  createGatewayModelClient,
  turnWakeConsumer,
} from "@/turn-steps/consumer";
import { createEngineContext } from "@/turn-steps/engine-context";
import { useAppContext } from "../fixtures/app-context";
import { useConfig } from "../fixtures/config";
import { createEngineFixture } from "../fixtures/engine";
import { freeLocalPort } from "../fixtures/local-port";
import { mswServer } from "../msw/server";
import { createRecordingDelivery } from "../fixtures/recording-delivery";

const THREAD_TS = "1712345.000100";
const THREAD_ID = "slack:C123:1712345.000100";
const WORK_TOPIC_ENV = { JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC: "preview_work" };

const port = await freeLocalPort();
const QUEUE_API_URL = `http://127.0.0.1:${port}`;
const testApp = useAppContext({
  options: { queue: { apiUrl: QUEUE_API_URL } },
});

let server: LocalVercelQueueServer | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.close();
  server = undefined;
});

const configure = (env: Env = {}): AppContext =>
  useConfig(testApp(), { queue: { apiUrl: QUEUE_API_URL } }, env);

function recordQueueRequests() {
  const topics: string[] = [];
  let acks = 0;
  mswServer.use(
    http.post(`${QUEUE_API_URL}/api/v3/topic/*`, ({ request }) => {
      const parts = new URL(request.url).pathname
        .replace("/api/v3/topic/", "")
        .split("/");
      if (parts.length === 1) topics.push(decodeURIComponent(parts[0]!));
      return passthrough();
    }),
    http.delete(`${QUEUE_API_URL}/api/v3/topic/*`, () => {
      acks += 1;
      return passthrough();
    }),
  );
  return { topics, acks: () => acks };
}

async function sendWake(app: AppContext): Promise<void> {
  await publishWake(createEngineContext(app), THREAD_ID);
}

async function wakeCallback(app: AppContext, run: () => void) {
  const engineCtx = createEngineContext(app);
  return engineCtx.queue.createCallback(
    await turnWakeConsumer(engineCtx, {
      app,
      registrations: getRegistrations(app),
      client: (wrapSend) => createGatewayModelClient(app, wrapSend),
      bot: app.config.bot,
      delivery: createRecordingDelivery().delivery,
      tools: (_turn, _inputs, _wake, client) => {
        run();
        return Promise.resolve({
          client,
          definitions: [],
          onSilentEnd: () => Promise.resolve([]),
          waitBeforeRequest: () => Promise.resolve(undefined),
          afterReply: () => Promise.resolve([]),
          close: () => {},
        });
      },
    }),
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

describe("Wake queue", { timeout: 60_000 }, () => {
  describe("turn-lifecycle:conversation-work-topic", () => {
    it("sends wakes on the topic that the build routes to the engine for JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC", async () => {
      server = await startLocalVercelQueueServer({ consumers: [], port });
      const requests = recordQueueRequests();

      await sendWake(configure());
      await sendWake(configure(WORK_TOPIC_ENV));

      const [defaultTopic, namedTopic] = requests.topics;
      expect({
        named: namedTopic !== defaultTopic,
        routes: queueCallbackRoutes(WORK_TOPIC_ENV)
          .filter(({ topic }) => topic === namedTopic)
          .map(({ route }) => route),
      }).toEqual({ named: true, routes: [JUNIOR_TURN_WAKE_CALLBACK_ROUTE] });
    });

    it("replies to a mention while JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC is set", async () => {
      vi.stubEnv(
        "JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC",
        WORK_TOPIC_ENV.JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC,
      );
      const fixture = await createEngineFixture();
      fixture.model.reply("Hello.");

      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Hello."]);
    });
  });

  describe("turn-lifecycle:kill-switch", () => {
    it("acknowledges a wake while conversation work is off, even with no secret to check it", async () => {
      const requests = recordQueueRequests();
      const app = configure({
        JUNIOR_CONVERSATION_WORK_ENABLED: "false",
        JUNIOR_SECRET: undefined,
      });
      const runs: string[] = [];
      const topic = "junior_test_wake";
      const url = `http://app.localhost/api/queue/${topic}`;
      const callback = await wakeCallback(app, () => runs.push("run"));
      server = await startLocalVercelQueueServer({
        consumers: [{ consumerGroup: "wakes", topic, url }],
        fetch: async (request) =>
          request.url === url
            ? await callback(request)
            : new Response(null, { status: 404 }),
        maxLeaseSeconds: 1,
        port,
      });

      await app.queue.send(topic, {
        threadId: THREAD_ID,
        signature: "signature",
        signatureVersion: "v1",
        signedAtMs: Date.now(),
      });

      await waitFor(() => requests.acks() === 1);
      expect(runs).toEqual([]);
    });
  });
});
