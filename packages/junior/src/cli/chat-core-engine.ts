import { randomUUID } from "node:crypto";
import { INPUT_MESSAGE_PAYLOAD_FIELD } from "@/core/turn/input-messages";
import { inputMessageOf } from "@/turn-records/input-message";
import { setTimeout as sleep } from "node:timers/promises";
import { localDestinationSchema } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createToolsFor } from "@/app/tool-support/create-tools";
import { staticToolDefinitions } from "@/app/tool-support/registry";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { startLocalVercelQueueServer } from "@/chat/queue/local-server";
import { startLocalOAuthCallbackServer } from "@/chat/local/oauth-callback-server";
import { createLocalOAuthState } from "@/chat/local/oauth-relay";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";
import { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import { destinationKey } from "@/chat/destination";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { threadEventText } from "@/threads/event-text";
import type { ThreadEvent } from "@/threads/history";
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
// ast-grep-ignore: no-engine-context-outside-root -- the composition root
import { createEngineContext } from "@/turn-steps/engine-context";
import { turnGroupKey } from "@/turn-inputs/group-key";
import { saveSlackUserNames } from "@/chat/slack/user";
import { turnEndTasksConsumer } from "@/turn-steps/turn-end-tasks";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { readTurnSettledMessages } from "@/turn-steps/turn-settled";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { createTurnTools } from "@/turn-steps/tools";
import type { TurnInputPayload } from "@/turn-records/input-payload";
import type { HostEngineContext } from "@/turn-records/scheduling";
import type { SandboxEgressSignalTransport } from "@/chat/egress/signals";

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

const TURN_WAIT_TIMEOUT_MS = 10 * 60_000;

const ENDED_STATES: ReadonlySet<TurnState> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export type CoreToolResult = {
  toolName: string;
  isError: boolean;
  text: string;
  details: unknown;
};

export type CoreEngineResult = {
  toolResults: CoreToolResult[];
  reply: string;
} & (
  | { outcome: "completed" }
  | { outcome: "failed" | "cancelled"; reason: string }
);

export type CoreChatSession = {
  send: (args: {
    threadId: string;
    message: string;
  }) => Promise<CoreEngineResult>;
  close: () => Promise<void>;
};

type EndedTurn = {
  turnId: string;
  state: TurnState;
  endReason: string | null;
};

async function waitForInputTurnEnd(
  { executor }: Pick<EngineContext, "executor">,
  input: { threadId: string; idempotencyKey: string },
  endHandled: (turnId: string) => boolean,
): Promise<EndedTurn> {
  const deadline = Date.now() + TURN_WAIT_TIMEOUT_MS;
  /* oxlint-disable no-await-in-loop -- Each read waits for the one before it. */
  while (Date.now() < deadline) {
    const turn = await findInputTurn({ executor }, input);
    if (turn && ENDED_STATES.has(turn.state) && endHandled(turn.turnId)) {
      const [ended] = await executor
        .db()
        .select({ endReason: juniorTurns.endReason })
        .from(juniorTurns)
        .where(eq(juniorTurns.id, turn.turnId));
      return {
        turnId: turn.turnId,
        state: turn.state,
        endReason: ended?.endReason ?? null,
      };
    }
    await sleep(TURN_POLL_INTERVAL_MS);
  }
  /* oxlint-enable no-await-in-loop */
  throw new Error(
    `The Turn of input ${input.idempotencyKey} did not end within ${TURN_WAIT_TIMEOUT_MS} ms`,
  );
}

async function toolResultEvents(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
): Promise<ThreadEvent[]> {
  return await createSqlThreadEventStore(executor, state).loadEventsOfType(
    threadId,
    "tool_result",
  );
}

function coreToolResults({ data }: ThreadEvent): CoreToolResult[] {
  if (data.type !== "tool_result") return [];
  return [
    {
      toolName:
        typeof data["toolName"] === "string" ? data["toolName"] : "tool",
      isError: data["isError"] === true,
      text: threadEventText(data) ?? "",
      details: data["details"],
    },
  ];
}

export async function startCoreChatSession(
  app: AppContext,
  args: {
    sandboxEgressSignals: SandboxEgressSignalTransport;
    deliverSignInLink: (request: OAuthAuthorizationRequest) => Promise<void>;
  },
): Promise<CoreChatSession> {
  const { config } = app;
  const engineCtx = createEngineContext(app);
  const { apiUrl } = config.queue;
  const port = apiUrl ? Number(new URL(apiUrl).port) : 0;
  if (!port) {
    throw new Error(
      "The CLI's local queue server needs a queue URL with a port, such as http://127.0.0.1:4100.",
    );
  }
  const replies = new Map<string, string[]>();
  const delivery: Delivery = {
    send: async ({ turnId, text }) => {
      replies.set(turnId, [...(replies.get(turnId) ?? []), text]);
      return {};
    },
  };
  const signInCallback = await startLocalOAuthCallbackServer(app, {
    engineCtx,
  });
  const turnWakeCallback = engineCtx.queue.createCallback(
    await turnWakeConsumer(engineCtx, {
      app,
      client: (wrapSend) => createGatewayModelClient(app, wrapSend),
      bot: config.bot,
      delivery,
      listToolDefinitions: staticToolDefinitions,
      tools: createTurnTools(
        {
          executor: engineCtx.executor,
          app,
          createTools: createToolsFor(app),
          sandboxEgressSignals: args.sandboxEgressSignals,
          deliverSlackSignIn,
          localSignIn: {
            callback: "loopback",
            createState: () => createLocalOAuthState(app, signInCallback.port),
            deliver: async (request) => {
              signInCallback.beginAuthorization(request.authorizationUrl);
              await args.deliverSignInLink(request);
              return "in_context";
            },
          },
        },
        config.bot,
      ),
    }),
  );
  const turnEndedCallback = engineCtx.queue.createCallback(
    turnEndedConsumer(engineCtx, delivery, app),
  );
  const settled = new Set<string>();
  const turnEndTasks = turnEndTasksConsumer(app, engineCtx, {
    saveSlackUserNames: (teamId, userIds) =>
      saveSlackUserNames(app, teamId, userIds),
  });
  const markSettled = readTurnSettledMessages(engineCtx, async ({ turnId }) => {
    settled.add(turnId);
  });
  const turnSettledCallback = engineCtx.queue.createCallback({
    ...turnEndTasks,
    handler: async (payload, metadata) => {
      await turnEndTasks.handler(payload, metadata);
      await markSettled.handler(payload, metadata);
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
  return {
    send: async ({ threadId, message }) => {
      const destination = localDestinationSchema.parse({
        platform: "local",
        threadId,
      });
      await app.stores.threads.recordActivity({
        threadId,
        destination,
        nowMs: Date.now(),
        source: "local",
        visibility: "private",
      });
      const source = {
        kind: "local",
        visibility: "private",
        threadId,
      } as const;
      const input = {
        threadId,
        idempotencyKey: `local-cli:${randomUUID()}`,
      };
      const lastSeq = Math.max(
        0,
        ...(await toolResultEvents(engineCtx, threadId)).map(({ seq }) => seq),
      );
      await appendInput(engineCtx, {
        ...input,
        actorIdentityId: SYSTEM_IDENTITY_ID,
        groupKey: turnGroupKey(SYSTEM_IDENTITY_ID, source),
        payload: {
          text: message,
          actor: LOCAL_ACTOR,
          [INPUT_MESSAGE_PAYLOAD_FIELD]: inputMessageOf({
            facts: { text: message, actor: LOCAL_ACTOR },
            source,
            visible: { authorIdentityId: SYSTEM_IDENTITY_ID },
          }),
        },
        sentAt: new Date(),
        source,
        destination,
        destinationKey: destinationKey(destination),
        delivery: "defer",
      });
      const turn = await waitForInputTurnEnd(engineCtx, input, (turnId) =>
        settled.has(turnId),
      );
      const toolResults = (await toolResultEvents(engineCtx, threadId))
        .filter(({ seq }) => seq > lastSeq)
        .flatMap(coreToolResults);
      const reply = (replies.get(turn.turnId) ?? []).join("\n\n");
      if (turn.state !== "completed") {
        return {
          toolResults,
          reply,
          outcome: turn.state === "cancelled" ? "cancelled" : "failed",
          reason: turn.endReason ?? turn.state,
        };
      }
      return { toolResults, reply, outcome: "completed" };
    },
    close: async () => {
      await Promise.all([server.close(), signInCallback.close()]);
    },
  };
}
