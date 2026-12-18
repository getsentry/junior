import { and, eq, inArray, sql } from "drizzle-orm";
import { leadReactions, readTurnAnswer } from "@/chat/turn-answer";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findTurn, type ClaimedTurn } from "@/core/turn/state";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorIdentities,
  juniorLeadRequests,
  juniorThreadEvents,
  juniorThreads,
} from "@/db/schema";
import { findReplyFailure } from "@/delivery/reply-failed";
import { isLead } from "@/threads/kind-behavior";
import { createSqlThreadEventStore, eventFromRow } from "@/threads/sql/history";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import { closeRequests, failTurnRequests } from "./requests";

export async function openLeadRequests(
  db: JuniorDatabase,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  inputMessageIds: readonly string[],
): Promise<void> {
  if (!inputMessageIds.length) return;
  const rows = await db
    .select({
      row: juniorThreadEvents,
      kind: juniorThreads.kind,
      author: juniorIdentities.kind,
    })
    .from(juniorThreadEvents)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.threadId, juniorThreadEvents.threadId),
    )
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreadEvents.actorIdentityId),
    )
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.threadId),
        eq(juniorThreadEvents.type, "message"),
        inArray(sql<string>`${juniorThreadEvents.payload}->>'messageId'`, [
          ...inputMessageIds,
        ]),
      ),
    );
  const opened = rows.flatMap(({ row, kind, author }) => {
    if (!isLead(kind) || author !== "user") return [];
    const { data } = eventFromRow(row);
    return data.type === "message" &&
      data.role === "user" &&
      !data.meta?.["eventType"] &&
      !data.meta?.["reviewItemChanges"]
      ? [
          {
            leadId: turn.threadId,
            messageSeq: row.seq,
            openedByTurn: turn.turnId,
          },
        ]
      : [];
  });
  if (opened.length)
    await db.insert(juniorLeadRequests).values(opened).onConflictDoNothing();
}

export async function settleLeadRequests(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turnId: string,
): Promise<void> {
  const turn = await findTurn({ executor }, turnId);
  if (!turn?.endedAt) return;
  const [thread] = await executor
    .db()
    .select({ kind: juniorThreads.kind })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, turn.threadId));
  if (!isLead(thread?.kind)) return;
  const endedAtMs = turn.endedAt.getTime();
  const history =
    turn.state === "completed" && !(await findReplyFailure({ executor }, turn))
      ? await loadTurnAgentHistory({ executor }, turn.turnId)
      : undefined;
  await executor.transaction(async () => {
    if (!history) {
      await failTurnRequests(executor.db(), turn.threadId, turn.turnId);
      return;
    }
    const answer = readTurnAnswer(history);
    const reactions = await closeRequests(
      executor.db(),
      turn.threadId,
      turn.turnId,
      {
        requests:
          answer && "reply" in answer ? answer.reply.requests : undefined,
        reactions: leadReactions(history),
      },
      endedAtMs,
    );
    if (reactions.length)
      await createSqlThreadEventStore(executor, state).append(
        turn.threadId,
        reactions,
      );
  });
}
