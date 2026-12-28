import * as z from "zod";
import { actorSchema } from "@sentry/junior-plugin-api";
import { and, eq } from "drizzle-orm";
import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import { readChildThreadSender } from "@/threads/sql/child-agents";
import { childAgentStillWorks } from "@/chat/child-agents/store";
import { parentResultActor } from "@/threads/kind-behavior";
import { findUpdateWatches } from "@/chat/child-agents/publish-agent-update";
import { isEventInboundMessageId } from "@/chat/events/inbound-message-id";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/core/history/host-event-types";
import { workerLostTurnUpdate } from "@/threads/turn-update";
import { readTurnAnswer } from "@/chat/turn-answer";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findTurnInputs } from "@/core/turn/inbox";
import { addOutboxRows } from "@/core/turn/outbox";
import { findTurnReplies, replyText } from "@/core/turn/replies";
import { WORKER_LOST_FAILURE_REASON } from "@/core/turn/failure";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { juniorThreadEvents } from "@/db/schema";
import {
  threadDestination,
  threadDestinationKey,
  watchDestination,
  watchDestinationKey,
} from "@/chat/child-agents/update-destination";
import type { HostEngineContext } from "@/turn-records/scheduling";
import { failedTurnAgentUpdate } from "@/turn-records/turn-failure";
import { inputSource } from "@/turn-records/input-source";
import { findTurnRequester } from "@/turn-records/requester";

const agentUpdateContentSchema = z
  .object({
    actor: actorSchema,
    status: z.enum(["done", "blocked", "failed"]),
    stillWorks: z.boolean(),
    text: z.string(),
  })
  .strict();

export type AgentUpdateContent = z.output<typeof agentUpdateContentSchema>;

const AGENT_UPDATE_EVENT = { name: "agent_update", version: 1 } as const;

export function readAgentUpdate(
  data: Record<string, unknown>,
): AgentUpdateContent | undefined {
  return data["type"] === "structured_event" &&
    data["namespace"] === JUNIOR_NATIVE_EVENT_NAMESPACE &&
    data["name"] === AGENT_UPDATE_EVENT.name
    ? agentUpdateContentSchema.parse(data["content"])
    : undefined;
}

function agentUpdateKey(turnId: string): string {
  return `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:${AGENT_UPDATE_EVENT.name}:${turnId}`;
}

export async function recordAgentUpdate(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  message: { threadId: string; turnId: string },
): Promise<void> {
  const turn = await findTurn(engineCtx, message.turnId);
  const endedAt = turn?.endedAt;
  if (!turn || !endedAt || !turn.startedAt || turn.state === "cancelled") {
    return;
  }
  const { executor } = engineCtx;
  const [sender, watchIds] = await Promise.all([
    readChildThreadSender(app, turn.threadId),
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
      (await childAgentStillWorks(app, turn.threadId)),
    actor: parentResultActor(
      requester.payload.actor,
      inputSource(requester.source).kind,
    ),
  };
  const idempotencyKey = agentUpdateKey(turn.turnId);
  await createSqlThreadEventStore(executor, engineCtx.state).append(
    turn.threadId,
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
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.threadId),
        eq(juniorThreadEvents.idempotencyKey, idempotencyKey),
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
            destination: threadDestination(sender.parentThreadId),
            destinationKey: threadDestinationKey(sender.parentThreadId),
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

async function findTurnWatchIds(
  app: Pick<BaseContext, "config" | "state">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  turn: TurnRecord,
  endedAt: Date,
): Promise<string[]> {
  const watches = await findUpdateWatches(
    app,
    turn.threadId,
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

async function turnUpdate(
  app: Pick<ThreadsContext, "stores">,
  engineCtx: Pick<HostEngineContext, "executor">,
  turn: TurnRecord,
): Promise<Omit<AgentUpdateContent, "actor" | "stillWorks">> {
  if (turn.failureReason === WORKER_LOST_FAILURE_REASON) {
    const thread = await app.stores.threads.get({
      threadId: turn.threadId,
    });
    if (!thread) {
      throw new Error(`No Thread for Turn ${turn.turnId}`);
    }
    return {
      status: "failed",
      text: workerLostTurnUpdate(thread.kind).text,
    };
  }
  if (turn.state === "failed") {
    return {
      status: "failed",
      text: (await failedTurnAgentUpdate(engineCtx, turn)).text,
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
  const replies = await findTurnReplies(engineCtx, turn.threadId, turn.turnId);
  const last = replies.at(-1);
  return { status: "done", text: (last && replyText(last)) ?? "" };
}
