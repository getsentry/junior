import { and, desc, eq } from "drizzle-orm";
import { listObjectsCreatedInTurn } from "@/threads/annotations";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findTurnPlace } from "@/core/turn/inbox";
import { addOutboxRows } from "@/core/turn/outbox";
import { juniorThreadEvents } from "@/db/schema";
import { noReplyNoteText } from "@/turn-records/run-answer";

export async function recordCreatedObjectNote(
  ctx: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
): Promise<void> {
  const place = await findTurnPlace(ctx, turn.turnId);
  if (!place) return;
  const [answer] = await ctx.executor
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.turnId, turn.turnId),
        eq(juniorThreadEvents.type, "tool_result"),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(1);
  if (!answer || !noReplyNoteText(answer)) return;
  const history = await loadTurnAgentHistory(ctx, turn.turnId);
  const firstReply = history.find((message) => message.role === "assistant");
  if (!firstReply) return;
  const created = await listObjectsCreatedInTurn(ctx.executor.db(), {
    turnId: turn.turnId,
    since: new Date(firstReply.timestamp),
  });
  if (created.length === 0) return;
  await addOutboxRows(ctx, turn, [{ eventSeq: answer.seq, ...place }]);
}
