import { and, eq } from "drizzle-orm";
import type { NewThreadEvent } from "@/threads/history";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import {
  setThreadStatus,
  turnEndStatus,
  type ThreadStatusWrite,
} from "@/threads/sql/stored-status";
import { hasTurnStarted, turnTerminalKey } from "@/threads/turn-lifecycle";
import { listWatches } from "@/chat/events/store";
import { readTurnAnswer } from "@/chat/turn-answer";
import { loadTurnAgentHistory } from "@/core/history/read";
import { asksPerson } from "@/turn-records/turn-result";
import type { TurnEndedMessage } from "@/core/turn/ended";
import { findTurnReplies } from "@/core/turn/replies";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { juniorTurnOutbox } from "@/db/schema";
import {
  threadDestinationSchema,
  watchDestinationSchema,
} from "@/chat/child-agents/update-destination";
import { undeliveredReplyMessageEvents } from "@/delivery/reply-messages";
import { findReplyFailure, type ReplyFailure } from "@/delivery/reply-failed";
import { TurnRepliesPendingError } from "@/delivery/turn-replies";
import type { HostEngineContext } from "@/turn-records/scheduling";
import { findTurnRequesterSource } from "@/turn-records/requester";
import { readTurnThread } from "@/turn-records/turn-behavior";

const SENTRY_EVENT_ID = /^[a-f0-9]{32}$/i;

export async function writeTurnEnded(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  message: TurnEndedMessage,
  botName: string,
  pendingReplies: "skip" | "retry" | "fail",
): Promise<void> {
  const turn = await findTurn({ executor }, message.turnId);
  const endedAt = turn?.endedAt;
  if (!turn || !endedAt || !(await hasTurnStarted({ executor }, turn))) {
    return;
  }
  const [pending] = await executor
    .db()
    .select({ id: juniorTurnOutbox.id })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.turnId, turn.turnId),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    )
    .limit(1);
  if (pending && pendingReplies === "skip") {
    return;
  }
  if (pending && pendingReplies === "retry") {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const { behavior } = await readTurnThread({ executor }, turn, {
    source: await findTurnRequesterSource({ executor }, turn),
  });
  const replies = behavior.gated
    ? []
    : await findTurnReplies({ executor }, turn.threadId, turn.turnId);
  const settled = (
    await executor
      .db()
      .select({
        destination: juniorTurnOutbox.destination,
        eventSeq: juniorTurnOutbox.eventSeq,
        state: juniorTurnOutbox.state,
      })
      .from(juniorTurnOutbox)
      .where(eq(juniorTurnOutbox.turnId, turn.turnId))
  ).filter(
    (row) =>
      !threadDestinationSchema.safeParse(row.destination).success &&
      !watchDestinationSchema.safeParse(row.destination).success,
  );
  const replied =
    replies.length > 0 ||
    settled.some((row) => row.state === "sent" || row.state === "skipped");
  const history =
    turn.state === "completed"
      ? await loadTurnAgentHistory({ executor }, turn.turnId)
      : undefined;
  const answer = history && readTurnAnswer(history);
  const blocked = answer !== undefined && "blocked" in answer;
  const replyFailure = await findReplyFailure({ executor }, turn);
  const liveWatch =
    turn.state === "completed" &&
    (await listWatches({ state }, { threadId: turn.threadId })).length > 0;
  const end = turnEndEvent(
    turn,
    endedAt.getTime(),
    replied,
    blocked,
    replyFailure,
  );
  const copies = await undeliveredReplyMessageEvents(
    { executor, state },
    turn,
    replies,
    settled,
    botName,
  );
  await executor.transaction(async () => {
    await createSqlThreadEventStore(executor, state).append(turn.threadId, [
      ...copies,
      end,
    ]);
    await setThreadStatus(
      executor.db(),
      [turn.threadId],
      endStatus(end, {
        awaitingAnswer:
          !blocked && history !== undefined && asksPerson(history),
        liveWatch,
      }),
    );
  });
}

function endStatus(
  end: NewThreadEvent,
  facts: { awaitingAnswer: boolean; liveWatch: boolean },
): ThreadStatusWrite {
  if (end.data.type !== "turn_completed") return { status: "failed" };
  const status = turnEndStatus({
    outcome: end.data.outcome,
    ...(facts.awaitingAnswer ? { awaitingAnswer: true } : undefined),
    ...(facts.liveWatch ? { liveWatch: true } : undefined),
  });
  return status ? { status } : { status: "idle", replaces: "working" };
}

function turnEndEvent(
  turn: TurnRecord,
  endedAtMs: number,
  replied: boolean,
  blocked: boolean,
  replyFailure: Pick<ReplyFailure, "eventId"> | undefined,
): NewThreadEvent {
  const base = {
    idempotencyKey: turnTerminalKey(turn.turnId),
    createdAtMs: endedAtMs,
  };
  if (turn.state === "completed" && replyFailure) {
    const { eventId } = replyFailure;
    return {
      ...base,
      data: {
        type: "turn_failed",
        turnId: turn.turnId,
        failureCode: "delivery_failed",
        ...(eventId && SENTRY_EVENT_ID.test(eventId) ? { eventId } : undefined),
      },
    };
  }
  if (turn.state === "failed") {
    return {
      ...base,
      data: {
        type: "turn_failed",
        turnId: turn.turnId,
        failureCode: turn.failureCode ?? "step_failed",
        ...(turn.failureReason
          ? { failureReason: turn.failureReason }
          : undefined),
        ...(turn.failureEventId && SENTRY_EVENT_ID.test(turn.failureEventId)
          ? { eventId: turn.failureEventId }
          : undefined),
      },
    };
  }
  return {
    ...base,
    data: {
      type: "turn_completed",
      turnId: turn.turnId,
      outcome:
        turn.state === "cancelled"
          ? "cancelled"
          : blocked
            ? "blocked"
            : replied
              ? "success"
              : "no_reply",
    },
  };
}
