// One Junior app for one parity test, on the Turn engine that it names. The
// test sends input only as signed Slack webhooks to the app's routes, and
// reads only what people see: Slack posts and the Conversation's events.
// Only `drain()` differs: main runs Turns from the in-process work queue, and
// core runs them from the local Vercel Queues server.
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { asc, eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { onTestFinished, vi, type TestOptions } from "vitest";
import { createApp } from "@/app";
import { createTimerWatch } from "@/chat/events/store";
import { juniorConversationEvents } from "@/db/schema";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";
import { startCoreTurnQueue } from "./core-turn-queue";
import { installGateway } from "./ai-gateway";
import { createInProcessWorkQueue } from "./in-process-work-queue";
import { slackApiOutbox } from "./slack-api-outbox";
import { authTestOk } from "./slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "./slack/factories/ids";
import { createSlackWebhookTestClient } from "./slack/webhook-client";

export type Engine = "main" | "core";

/** The engines that each parity test runs on. */
export const ENGINES: Engine[] = ["main", "core"];

const SLACK_TEAM_ID = "T123";
const SCHEDULER_SECRET = "parity-scheduler-secret";
// A drain that is not idle by then fails, so a stuck Turn fails its test.
const IDLE_TIMEOUT_MS = 10_000;
// Marks the fixture's own call that brings a retried message back.
const RETRY_NOW = "x-fixture-retry-now";

/**
 * Test options for a test of a known core gap: the core run must fail. When
 * core closes the gap, that run fails, so the marker must go.
 */
export function coreGap(engine: Engine): TestOptions {
  return { fails: engine === "core" };
}

/** The Conversation of a Slack thread in the fixture's channel or DM. */
export function slackConversationId(
  threadTs: string,
  channel: "channel" | "dm" = "channel",
): string {
  const channelId = channel === "dm" ? TEST_DM_CHANNEL_ID : TEST_CHANNEL_ID;
  return `slack:${channelId}:${threadTs}`;
}

// Core's queue client reads the server URL from config when the app starts.
async function freeLocalPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (!address || typeof address === "string") {
    throw new Error("No free port for the local queue server");
  }
  return address.port;
}

/** One stored Conversation event, as the dashboard transcript reads it. */
export interface ConversationEvent {
  type: string;
  payload: Record<string, unknown>;
}

/**
 * Start the app on `engine` for the current test. The app and its queues
 * close when the test ends.
 */
export async function createEngineFixture({ engine }: { engine: Engine }) {
  vi.stubEnv("JUNIOR_TURN_ENGINE", engine);
  vi.stubEnv("JUNIOR_SCHEDULER_SECRET", SCHEDULER_SECRET);
  if (engine === "core") {
    vi.stubEnv(
      "JUNIOR_QUEUE_API_URL",
      `http://127.0.0.1:${await freeLocalPort()}`,
    );
  }
  // The last test's teardown lets its held Turns finish after the Slack mock
  // reset, so their posts would count here.
  resetSlackApiMockState();
  mswServer.use(
    http.post("https://slack.com/api/auth.test", () =>
      HttpResponse.json(authTestOk({ userId: TEST_BOT_USER_ID })),
    ),
  );
  const model = await installGateway();
  const workQueue = createInProcessWorkQueue();
  const background = new Set<Promise<unknown>>();
  const errors: unknown[] = [];
  const track = (task: Promise<unknown>) => {
    const tracked = task.catch((error: unknown) => {
      errors.push(error);
    });
    background.add(tracked);
    void tracked.finally(() => background.delete(tracked));
  };
  const deployed = await createApp({
    // Recall and extraction call the model on their own; no parity test
    // covers them yet.
    memory: { disableRecall: true, disableExtraction: true },
    conversationWorkQueue: (consume) => workQueue.connect(consume),
    pluginTaskQueue: (consume) => ({
      send: async (message) => track(consume(message)),
    }),
    backgroundCompactionQueue: (consume) => ({
      send: async (message) => track(consume(message)),
    }),
    waitUntil: (task) => track(typeof task === "function" ? task() : task),
  });
  // While set, core's queue holds its pushes, as main's queue holds its
  // deliveries, so inputs that arrive meanwhile wait together.
  let corePushGate: Promise<void> | undefined;
  const turnQueue = await startCoreTurnQueue(deployed.context, {
    fetch: async (request) => {
      await corePushGate;
      return await deployed.app.request(request);
    },
    track,
  });
  // Core's queue server holds delayed wakes, such as an Event's, unseen.
  let coreWakeDueAtMs = 0;
  // A message whose consumer asked to retry it, such as a Slack receipt
  // that waits for its Turn's replies, comes back when its lease ends. The
  // app sets a lease's end with PATCH and acks its message with DELETE.
  const retryLeases = new Set<string>();
  const noteDelayedWake = ({ request }: { request: Request }) => {
    if (!turnQueue || !request.url.startsWith(turnQueue.url.origin)) return;
    const lease = new URL(request.url).pathname.match(/^.*\/lease\/[^/]+/)?.[0];
    if (
      lease &&
      request.method === "PATCH" &&
      !request.headers.has(RETRY_NOW)
    ) {
      retryLeases.add(lease);
    }
    if (lease && request.method === "DELETE") retryLeases.delete(lease);
    if (lease) return;
    const delaySeconds = Number(request.headers.get("vqs-delay-seconds") ?? 0);
    coreWakeDueAtMs = Math.max(
      coreWakeDueAtMs,
      Date.now() + delaySeconds * 1000,
    );
  };
  mswServer.events.on("request:start", noteDelayedWake);
  onTestFinished(() => {
    mswServer.events.removeListener("request:start", noteDelayedWake);
  });
  // Settled work can start more work, such as core's delivery after its
  // wake, so wait until none is left.
  const settle = async () => {
    while (workQueue.pending().length > 0 || background.size > 0) {
      // A closed queue ends a delayed wake at once.
      while (workQueue.startDelayedDelivery());
      await Promise.allSettled([...workQueue.pending(), ...background]);
    }
  };
  // No reply of this test may reach a later one.
  onTestFinished(async () => {
    model.releaseHeld();
    workQueue.close();
    await settle();
    // Closing waits for running pushes, and their work may still post.
    await turnQueue?.close();
    await settle();
    await deployed.context.close();
  });

  const slack = createSlackWebhookTestClient({
    signingSecret: process.env["SLACK_SIGNING_SECRET"] ?? "",
  });
  let eventSequence = 0;
  const postSlackEvent = async (
    event: Record<string, unknown>,
    delivery: { eventId?: string; retryNum?: number } = {},
  ): Promise<string> => {
    eventSequence += 1;
    const eventId = delivery.eventId ?? `EvPARITY${eventSequence}`;
    const signed = slack.event({
      token: "test-token",
      team_id: SLACK_TEAM_ID,
      api_app_id: "A_TEST",
      type: "event_callback",
      event_id: eventId,
      event_time: Math.floor(Date.now() / 1000),
      event,
    });
    const headers = new Headers(signed.headers);
    if (delivery.retryNum !== undefined) {
      headers.set("x-slack-retry-num", String(delivery.retryNum));
      headers.set("x-slack-retry-reason", "http_timeout");
    }
    const response = await deployed.app.request(
      new Request(signed, { headers }),
    );
    if (response.status !== 200) {
      throw new Error(`Slack webhook returned ${response.status}`);
    }
    return eventId;
  };
  const slackMessage = (args: {
    text: string;
    ts: string;
    threadTs?: string | undefined;
  }) => ({
    user: TEST_USER_ID,
    text: args.text,
    channel: TEST_CHANNEL_ID,
    ts: args.ts,
    event_ts: args.ts,
    ...(args.threadTs ? { thread_ts: args.threadTs } : undefined),
  });

  const retryNow = async () => {
    if (!turnQueue) return;
    const leases = [...retryLeases];
    retryLeases.clear();
    for (const lease of leases) {
      // A lease that ended meanwhile answers 409, and has nothing to retry.
      await fetch(new URL(`${lease}/visibility`, turnQueue.url.origin), {
        method: "PATCH",
        headers: {
          authorization: "Bearer fixture",
          [RETRY_NOW]: "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ visibilityTimeoutSeconds: 0 }),
      });
    }
  };

  const drain = async (): Promise<void> => {
    const startedAtMs = Date.now();
    for (;;) {
      const pending = [...workQueue.pending(), ...background];
      if (pending.length === 0) {
        // Let work that a finished delivery started reach a queue.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const idle = workQueue.pending().length === 0 && background.size === 0;
        // With no push running, each lease left is a retry's backoff, which
        // is not behavior, so its message comes back now.
        if (idle && retryLeases.size > 0) {
          await retryNow();
          continue;
        }
        if (idle && Date.now() >= coreWakeDueAtMs) break;
        if (idle) {
          // The server pushes a due wake on its own timer.
          await new Promise((resolve) =>
            setTimeout(resolve, coreWakeDueAtMs - Date.now() + 50),
          );
        }
        continue;
      }
      // A main wake only tells the worker to check its Conversation, so a
      // wake that waits for its delay can come early. When the worker asks
      // for more time, the wait is real, and the budget starts when it ends.
      if (background.size === 0 && workQueue.startDelayedDelivery()) continue;
      const deadline =
        Math.max(startedAtMs, workQueue.latestStartAtMs(), coreWakeDueAtMs) +
        IDLE_TIMEOUT_MS;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error(`Not idle within ${IDLE_TIMEOUT_MS / 1000} seconds`);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => {
          timer = setTimeout(resolve, remainingMs);
        }),
      ]).finally(() => clearTimeout(timer));
    }
    const unexpected = model.takeUnexpected();
    if (unexpected.length > 0) {
      throw new Error(`The model got no reply for: ${unexpected.join(", ")}`);
    }
    const failed = [...workQueue.takeErrors(), ...errors.splice(0)];
    if (failed.length > 0) {
      throw new AggregateError(failed, "Background work failed");
    }
  };

  return {
    model,
    drain,
    /**
     * A person mentions Junior in the channel. Slack sends it twice, as
     * `app_mention` and as `message`, with one `ts`. Returns the event id of
     * the `app_mention`.
     */
    mention: async (args: { text: string; ts: string; threadTs?: string }) => {
      const message = slackMessage({
        ...args,
        text: `<@${TEST_BOT_USER_ID}> ${args.text}`,
      });
      const eventId = await postSlackEvent({ ...message, type: "app_mention" });
      await postSlackEvent({
        ...message,
        type: "message",
        channel_type: "channel",
      });
      return { eventId, event: { ...message, type: "app_mention" } };
    },
    /** A person sends Junior a direct message, with no mention. */
    directMessage: async (args: { text: string; ts: string }) =>
      await postSlackEvent({
        ...slackMessage(args),
        channel: TEST_DM_CHANNEL_ID,
        type: "message",
        channel_type: "im",
      }),
    /** Slack sends any other event, such as `reaction_added`. */
    slackEvent: async (event: Record<string, unknown>) =>
      await postSlackEvent(event),
    /** Slack sends an event again, as it does when the first ack is late. */
    retry: async (event: Record<string, unknown>, eventId: string) => {
      await postSlackEvent(event, { eventId, retryNum: 1 });
    },
    /** A person posts in a thread without a mention. */
    threadMessage: async (args: {
      text: string;
      ts: string;
      threadTs: string;
    }) =>
      await postSlackEvent({
        ...slackMessage(args),
        type: "message",
        channel_type: "channel",
      }),
    /** A person presses Slack's native stop button in a thread. */
    stopButton: async (args: { eventTs: string; threadTs: string }) =>
      await postSlackEvent({
        type: "agent_session_stopped",
        channel: TEST_CHANNEL_ID,
        event_ts: args.eventTs,
        streaming_message_ts: [],
        thread_ts: args.threadTs,
        user: TEST_USER_ID,
      }),
    /** A timer Watch that the person set fires on the heartbeat route. */
    timerFires: async (args: { conversationId: string; intent: string }) => {
      await createTimerWatch(deployed.context, {
        conversationId: args.conversationId,
        creator: {
          actor: {
            platform: "slack",
            teamId: SLACK_TEAM_ID,
            userId: TEST_USER_ID,
          },
        },
        toolCallId: randomUUID(),
        afterMs: 0,
        intent: args.intent,
      });
      const response = await deployed.app.request(
        new Request("http://fixture.localhost/api/internal/heartbeat", {
          headers: { authorization: `Bearer ${SCHEDULER_SECRET}` },
        }),
      );
      if (response.status !== 202) {
        throw new Error(`Heartbeat returned ${response.status}`);
      }
    },
    /**
     * Send inputs that wait together: no Turn starts until `send` finishes,
     * as when they reach a busy worker at once.
     */
    together: async (send: () => Promise<void>) => {
      let open!: () => void;
      corePushGate = new Promise((resolve) => {
        open = resolve;
      });
      workQueue.hold();
      try {
        await send();
      } finally {
        workQueue.release();
        corePushGate = undefined;
        open();
      }
    },
    /** Text of each message that Junior posted in a thread, oldest first. */
    slackPosts: (threadTs: string) =>
      slackApiOutbox
        .messages()
        .filter((call) => call.params["thread_ts"] === threadTs)
        .map((call) => String(call.params["text"])),
    /** Names of the reactions that Junior added to a message, oldest first. */
    slackReactions: (messageTs: string) =>
      slackApiOutbox
        .reactionAdds()
        .filter((call) => call.params["timestamp"] === messageTs)
        .map((call) => String(call.params["name"])),
    /** The reactions that Junior's adds and removals leave on a message. */
    slackReactionsShown: (messageTs: string) => {
      const shown = new Set<string>();
      for (const call of getCapturedSlackApiCalls()) {
        if (call.params["timestamp"] !== messageTs) continue;
        const name = String(call.params["name"]);
        if (call.method === "reactions.add") shown.add(name);
        if (call.method === "reactions.remove") shown.delete(name);
      }
      return [...shown];
    },
    /** The stored events of a Conversation, oldest first. */
    events: async (conversationId: string): Promise<ConversationEvent[]> =>
      await deployed.context.sql
        .db()
        .select({
          type: juniorConversationEvents.type,
          payload: juniorConversationEvents.payload,
        })
        .from(juniorConversationEvents)
        .where(eq(juniorConversationEvents.conversationId, conversationId))
        .orderBy(asc(juniorConversationEvents.seq)),
  };
}
