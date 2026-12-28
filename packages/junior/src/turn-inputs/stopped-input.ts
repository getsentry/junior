import { and, inArray, isNotNull } from "drizzle-orm";
import type { SourcedUnreadInput } from "@/core/turn/inbox";
import { juniorTurns } from "@/db/schema";
import { stopShowsWaitingInput } from "@/threads/kind-behavior";
import { recordInputParticipants } from "@/threads/sql/history";
import { returnedStopMessages } from "@/turn-inputs/returned-stop-messages";
import type { HostEngineContext } from "@/turn-records/scheduling";
import { writeHeldInputs } from "@/turn-inputs/held-input";
import { inputMessageId } from "@/turn-records/input-message";

export async function writeStoppedInputs(
  host: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  {
    turnIds,
    waiting,
    returnedToUserIds,
  }: {
    turnIds: readonly string[];
    waiting: readonly SourcedUnreadInput[];
    returnedToUserIds: readonly string[];
  },
): Promise<void> {
  const shown = waiting.filter((input) =>
    stopShowsWaitingInput(input.source.kind),
  );
  const returnedIds = new Set(
    returnedStopMessages(shown, returnedToUserIds).map(
      (message) => message.inboundMessageId,
    ),
  );
  // TODO: Skip returned text also before a Turn starts, once every client gives it back; until then the skip loses the person's only copy.
  const skipsReturned =
    returnedIds.size > 0 && (await anyStarted(host.executor, turnIds));
  const written = skipsReturned
    ? shown.filter((input) => !returnedIds.has(input.idempotencyKey))
    : shown;
  if (written.length === 0) return;
  await writeHeldInputs(host, threadId, {
    inputIds: written.map((input) => input.inputId),
    reason: "stop",
  });
  await recordInputParticipants(
    host.executor,
    threadId,
    written.map(inputMessageId),
  );
}

async function anyStarted(
  executor: HostEngineContext["executor"],
  turnIds: readonly string[],
): Promise<boolean> {
  if (turnIds.length === 0) return false;
  const [started] = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        inArray(juniorTurns.id, [...turnIds]),
        isNotNull(juniorTurns.startedAt),
      ),
    )
    .limit(1);
  return started !== undefined;
}
