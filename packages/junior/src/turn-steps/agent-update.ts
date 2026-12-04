// The agent update of an ended core Turn: its final text, its answer, or its
// failure. The commit that ends the Turn writes it, with an outbox row bound
// for a child agent's parent and one for each Watch on the Conversation, and
// delivery sends each one. Like main's `publishTerminal`, a cancelled Turn
// reports nothing: new input or a stop replaced it.
import * as z from "zod";
import { actorSchema } from "@sentry/junior-plugin-api";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { readChildConversationSender } from "@/chat/child-agents/child-input";
import { childAgentStillWorks } from "@/chat/child-agents/store";
import { parentResultActor } from "@/chat/conversations/kind-behavior";
import { findUpdateWatches } from "@/chat/conversations/watch-events";
import { isEventInboundMessageId } from "@/chat/events/inbound-message-id";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/chat/conversations/structured-events";
import {
  failedTurnUpdate,
  workerLostTurnUpdate,
} from "@/chat/conversations/turn-update";
import { readTurnAnswer } from "@/chat/turn-answer";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findTurnInputs } from "@/core/turn/inbox";
import { addOutboxRows } from "@/core/turn/outbox";
import { findTurnReplies, replyText } from "@/core/turn/replies";
import { WORKER_LOST_FAILURE_REASON } from "@/core/turn/failure";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { juniorConversationEvents } from "@/db/schema";
import {
  conversationDestination,
  conversationDestinationKey,
  watchDestination,
  watchDestinationKey,
} from "@/delivery/destination";
import type { HostEngineContext } from "./engine-context";
import { compat__turnFailureLabels } from "./compat__turn-failure";
import { inputSource } from "./input-source";
import { findTurnRequester } from "./requester";

const agentUpdateContentSchema = z
  .object({
    actor: actorSchema,
    status: z.enum(["done", "blocked", "failed"]),
    // A `done` Turn whose own child agents still worked when it ended: its
    // text is a message, not its result. Main decides this before its stop.
    stillWorks: z.boolean(),
    text: z.string(),
  })
  .strict();

/** The stored content of one `agent_update` event. */
export type AgentUpdateContent = z.output<typeof agentUpdateContentSchema>;

// A Junior-native event that no transcript shows. Its `actor` is the Actor
// that the parent's Turn for the update runs as.
const AGENT_UPDATE_EVENT = { name: "agent_update", version: 1 } as const;

/** Reads the content of a stored `agent_update` event, if it is one. */
export function readAgentUpdate(
  data: Record<string, unknown>,
): AgentUpdateContent | undefined {
  return data["type"] === "structured_event" &&
    data["namespace"] === JUNIOR_NATIVE_EVENT_NAMESPACE &&
    data["name"] === AGENT_UPDATE_EVENT.name
    ? agentUpdateContentSchema.parse(data["content"])
    : undefined;
}

/** The idempotency key of a Turn's `agent_update` event. */
function agentUpdateKey(turnId: string): string {
  return `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:${AGENT_UPDATE_EVENT.name}:${turnId}`;
}

/**
 * Writes the agent update of a Turn that completed or failed, with an outbox
 * row bound for a child agent's parent and one for each Watch that gets it.
 * Call it in the transaction that ends the Turn, as the host's
 * `recordTurnEnd` does. A repeat writes none of them again.
 */
export async function recordAgentUpdate(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  const turn = await findTurn(engineCtx, message.turnId);
  const endedAt = turn?.endedAt;
  if (!turn || !endedAt || !turn.startedAt || turn.state === "cancelled") {
    return;
  }
  const { executor } = engineCtx;
  const [sender, watchIds] = await Promise.all([
    readChildConversationSender(app, turn.conversationId),
    findTurnWatchIds(app, engineCtx, turn, endedAt),
  ]);
  if (!sender && watchIds.length === 0) {
    return;
  }
  const { requester } = await findTurnRequester({ app, executor }, turn);
  const update = await turnUpdate(app, engineCtx, turn);
  const content: AgentUpdateContent = {
    ...update,
    stillWorks:
      update.status === "done" &&
      (await childAgentStillWorks(app, turn.conversationId)),
    actor: parentResultActor(
      requester.payload.actor,
      inputSource(requester.source).kind,
    ),
  };
  const idempotencyKey = agentUpdateKey(turn.turnId);
  await createSqlConversationEventStore(executor, engineCtx.state).append(
    turn.conversationId,
    [
      {
        idempotencyKey,
        createdAtMs: endedAt.getTime(),
        data: {
          type: "structured_event",
          namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
          name: AGENT_UPDATE_EVENT.name,
          version: AGENT_UPDATE_EVENT.version,
          turnId: turn.turnId,
          content: agentUpdateContentSchema.parse(content),
        },
      },
    ],
    { activity: "preserve" },
  );
  const [row] = await executor
    .db()
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, turn.conversationId),
        eq(juniorConversationEvents.idempotencyKey, idempotencyKey),
      ),
    );
  if (!row) {
    throw new Error(`No agent update for Turn ${turn.turnId}`);
  }
  await addOutboxRows({ executor }, turn, [
    ...(sender
      ? [
          {
            eventSeq: row.seq,
            destination: conversationDestination(sender.parentConversationId),
            destinationKey: conversationDestinationKey(
              sender.parentConversationId,
            ),
          },
        ]
      : []),
    ...watchIds.map((watchId) => ({
      eventSeq: row.seq,
      destination: watchDestination(watchId),
      destinationKey: watchDestinationKey(watchId),
    })),
  ]);
}

// The Watches that get the Turn's update, as main's `publishAgentUpdate`
// matches them. As on main, a completed Turn that only Watch Events started
// reaches no Watch, so a watcher is not woken for each Event that the
// Conversation itself watches. Main reads that from `turn_started`, whose ids
// on core are not the inputs' own.
async function findTurnWatchIds(
  app: Pick<AppContext, "config" | "state">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  turn: TurnRecord,
  endedAt: Date,
): Promise<string[]> {
  const watches = await findUpdateWatches(
    app,
    turn.conversationId,
    endedAt.getTime(),
    engineCtx.state,
  );
  if (watches.length === 0) {
    return [];
  }
  if (turn.state === "failed") {
    return watches.map(({ watch }) => watch.id);
  }
  const inputs = await findTurnInputs(engineCtx, turn.turnId);
  if (
    inputs.length > 0 &&
    inputs.every((input) => isEventInboundMessageId(input.idempotencyKey))
  ) {
    return [];
  }
  return watches.map(({ watch }) => watch.id);
}

// As main: a failed Turn reports its failure code, and one whose worker died
// on its last try says so, as main's worker give-up does. Any other Turn
// reports its answer, else its last reply, which is the child's final text.
async function turnUpdate(
  app: Pick<AppContext, "stores">,
  engineCtx: Pick<HostEngineContext, "executor">,
  turn: TurnRecord,
): Promise<Omit<AgentUpdateContent, "actor" | "stillWorks">> {
  if (turn.failureReason === WORKER_LOST_FAILURE_REASON) {
    const conversation = await app.stores.conversations.get({
      conversationId: turn.conversationId,
    });
    if (!conversation) {
      throw new Error(`No Conversation for Turn ${turn.turnId}`);
    }
    return {
      status: "failed",
      text: workerLostTurnUpdate(conversation.kind).text,
    };
  }
  if (turn.state === "failed") {
    return {
      status: "failed",
      text: failedTurnUpdate(compat__turnFailureLabels(turn).failureCode).text,
    };
  }
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (answer && "blocked" in answer) {
    return { status: "blocked", text: answer.blocked.missing };
  }
  if (answer && "noReply" in answer) {
    return { status: "done", text: answer.noReply.note ?? "" };
  }
  if (answer) {
    return { status: "done", text: answer.reply.text };
  }
  const replies = await findTurnReplies(
    engineCtx,
    turn.conversationId,
    turn.turnId,
  );
  const last = replies.at(-1);
  return { status: "done", text: (last && replyText(last)) ?? "" };
}
