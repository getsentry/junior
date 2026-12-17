import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { localDestinationSchema } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { startLocalVercelQueueServer } from "@/chat/queue/local-server";
import { startLocalOAuthCallbackServer } from "@/chat/local/oauth-callback-server";
import { createLocalOAuthState } from "@/chat/local/oauth-relay";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { projectThreadEvents } from "@/chat/pi/thread-events";
import type { EngineContext } from "@/core/engine-context";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { findInputTurn } from "@/core/turn/inbox";
import { appendInput } from "@/core/turn/schedule";
import { juniorTurns } from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";
import type { Delivery } from "@/delivery/deliver";
import {
  createGatewayModelClient,
  turnWakeConsumer,
} from "@/turn-steps/consumer";
import { createEngineContext } from "@/turn-steps/engine-context";
import { turnGroupKey } from "@/turn-steps/group-key";
import { turnEndTasksConsumer } from "@/turn-steps/turn-end-tasks";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { createTurnTools } from "@/turn-steps/tools";
import type { TurnInputPayload } from "@/turn-steps/input-payload";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import type { SandboxEgressSignalTransport } from "@/chat/sandbox/egress/signals";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";

const LOCAL_ACTOR: TurnInputPayload["actor"] = {
  fullName: "Local CLI",
  platform: "local",
  userId: "local-cli",
  userName: "local",
};

const TURN_POLL_INTERVAL_MS = 250;

const TURN_WAKE_CALLBACK_URL = `http://cli.localhost/${TURN_WAKE_TOPIC}`;
const TURN_ENDED_CALLBACK_URL = `http://cli.localhost/${TURN_ENDED_TOPIC}`;
const TURN_SETTLED_CALLBACK_URL = `http://cli.localhost/${TURN_SETTLED_TOPIC}`;

const NO_DELIVERY: Delivery = {
  send: async () => {
    throw new Error("The CLI has no Destination to send a reply to");
  },
};

const TURN_WAIT_TIMEOUT_MS = 10 * 60_000;

const ENDED_STATES: ReadonlySet<TurnState> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export type CoreEngineResult =
  | { outcome: "completed"; reply: string }
  | { outcome: "failed" | "cancelled"; reason: string };

type EndedTurn = { state: TurnState; endReason: string | null };

async function waitForInputTurnEnd(
  { executor }: Pick<EngineContext, "executor">,
  input: { threadId: string; idempotencyKey: string },
  endHandled: () => boolean,
): Promise<EndedTurn> {
  const deadline = Date.now() + TURN_WAIT_TIMEOUT_MS;
  /* oxlint-disable no-await-in-loop -- Each read waits for the one before it. */
  while (Date.now() < deadline) {
    const turn = await findInputTurn({ executor }, input);
    if (turn && ENDED_STATES.has(turn.state) && endHandled()) {
      const [ended] = await executor
        .db()
        .select({ endReason: juniorTurns.endReason })
        .from(juniorTurns)
        .where(eq(juniorTurns.id, turn.turnId));
      return { state: turn.state, endReason: ended?.endReason ?? null };
    }
    await sleep(TURN_POLL_INTERVAL_MS);
  }
  /* oxlint-enable no-await-in-loop */
  throw new Error(
    `The Turn of input ${input.idempotencyKey} did not end within ${TURN_WAIT_TIMEOUT_MS} ms`,
  );
}

async function lastAssistantText(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
): Promise<string> {
  const events = await createSqlThreadEventStore(
    executor,
    state,
  ).loadCurrentHistory(threadId);
  const reply = projectThreadEvents(events)
    .messages.filter((message) => message.role === "assistant")
    .at(-1);
  return (reply?.content ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
}

export async function runCoreEnginePrompt(
  app: AppContext,
  args: {
    threadId: string;
    message: string;
    sandboxEgressSignals: SandboxEgressSignalTransport;
    deliverSignInLink: (request: OAuthAuthorizationRequest) => Promise<void>;
  },
): Promise<CoreEngineResult> {
  const { config } = app;
  const engineCtx = createEngineContext(app);
  const { apiUrl } = config.queue;
  const port = apiUrl ? Number(new URL(apiUrl).port) : 0;
  if (!port) {
    throw new Error(
      "--engine core runs a local queue server. Set JUNIOR_QUEUE_API_URL to a free local URL with a port, such as http://127.0.0.1:4100.",
    );
  }
  const signInCallback = await startLocalOAuthCallbackServer(app, {
    engineCtx,
  });
  const turnWakeCallback = engineCtx.queue.createCallback(
    await turnWakeConsumer(engineCtx, {
      app,
      client: (wrapSend) => createGatewayModelClient(app, wrapSend),
      bot: config.bot,
      delivery: NO_DELIVERY,
      compat__mainWorkQueue: createVercelThreadWorkQueue(app),
      tools: createTurnTools(
        {
          executor: engineCtx.executor,
          app,
          compat__mainWorkQueue: createVercelThreadWorkQueue(app),
          sandboxEgressSignals: args.sandboxEgressSignals,
          localSignIn: {
            createState: () => createLocalOAuthState(app, signInCallback.port),
            deliver: async (request) => {
              signInCallback.beginAuthorization(request.authorizationUrl);
              await args.deliverSignInLink(request);
            },
          },
        },
        config.bot,
      ),
    }),
  );
  let endHandled = false;
  const turnEndedCallback = engineCtx.queue.createCallback(
    turnEndedConsumer(
      engineCtx,
      NO_DELIVERY,
      app,
      createVercelThreadWorkQueue(app),
    ),
  );
  const turnEndTasks = turnEndTasksConsumer(app, engineCtx);
  const turnSettledCallback = engineCtx.queue.createCallback({
    ...turnEndTasks,
    handler: async (payload, metadata) => {
      await turnEndTasks.handler(payload, metadata);
      endHandled = true;
    },
  });
  const server = await startLocalVercelQueueServer({
    consumers: [
      {
        consumerGroup: "local",
        topic: engineCtx.queue.wakeTopic,
        url: TURN_WAKE_CALLBACK_URL,
      },
      {
        consumerGroup: "local",
        topic: TURN_ENDED_TOPIC,
        url: TURN_ENDED_CALLBACK_URL,
      },
      {
        consumerGroup: "local",
        topic: TURN_SETTLED_TOPIC,
        url: TURN_SETTLED_CALLBACK_URL,
      },
    ],
    fetch: async (request) =>
      request.url === TURN_WAKE_CALLBACK_URL
        ? turnWakeCallback(request)
        : request.url === TURN_ENDED_CALLBACK_URL
          ? turnEndedCallback(request)
          : request.url === TURN_SETTLED_CALLBACK_URL
            ? turnSettledCallback(request)
            : new Response(null, { status: 404 }),
    port,
  });
  try {
    await app.stores.threads.recordActivity({
      threadId: args.threadId,
      destination: localDestinationSchema.parse({
        platform: "local",
        threadId: args.threadId,
      }),
      nowMs: Date.now(),
      source: "local",
      visibility: "private",
    });
    const payload: TurnInputPayload = {
      text: args.message,
      actor: LOCAL_ACTOR,
    };
    const source = {
      kind: "local",
      visibility: "private",
      threadId: args.threadId,
    } as const;
    const input = {
      threadId: args.threadId,
      idempotencyKey: `local-cli:${randomUUID()}`,
    };
    await appendInput(engineCtx, {
      ...input,
      actorIdentityId: SYSTEM_IDENTITY_ID,
      groupKey: turnGroupKey(SYSTEM_IDENTITY_ID, source),
      payload,
      sentAt: new Date(),
      source,
      destination: null,
      destinationKey: null,
      delivery: "defer",
    });
    const turn = await waitForInputTurnEnd(engineCtx, input, () => endHandled);
    if (turn.state !== "completed") {
      return {
        outcome: turn.state === "cancelled" ? "cancelled" : "failed",
        reason: turn.endReason ?? turn.state,
      };
    }
    return {
      outcome: "completed",
      reply: await lastAssistantText(engineCtx, args.threadId),
    };
  } finally {
    await Promise.all([server.close(), signInCallback.close()]);
  }
}
