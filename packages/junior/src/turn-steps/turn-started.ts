import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { juniorThreads } from "@/db/schema";
import { recordInputParticipants } from "@/threads/sql/history";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { TurnStartFacts } from "@/core/turn/started";
import type { ClaimedTurn } from "@/core/turn/state";
import { inputSource } from "./input-source";
import { compat__personMessageId } from "./compat__message-id";
import { readsFirstTurnInputs } from "./requester";

export async function turnStartFacts(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId">,
  inputs: readonly UnreadInput[],
): Promise<TurnStartFacts> {
  const destination = await findTurnDestination({ executor }, turn.turnId);
  return {
    surface: destination?.["platform"] === "slack" ? "slack" : "api",
    messageIds: new Map(
      inputs.map((input) => [input.inputId, compat__personMessageId(input)]),
    ),
    laterMessageIds: new Set(
      inputs
        .filter((input) => inputSource(input.source).kind !== "slack")
        .map(compat__personMessageId),
    ),
  };
}

export async function recordTurnStarters(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  inputs: UnreadInput[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) {
    return;
  }
  await recordInputParticipants(
    executor,
    turn.threadId,
    inputs.map(compat__personMessageId),
  );
  await setChildActor({ executor }, turn.threadId, inputs[0]);
}

async function setChildActor(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  input: Pick<UnreadInput, "actorIdentityId"> | undefined,
): Promise<void> {
  if (!input?.actorIdentityId) {
    return;
  }
  await executor
    .db()
    .update(juniorThreads)
    .set({
      actorIdentityId: input.actorIdentityId,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(juniorThreads.threadId, threadId),
        isNotNull(juniorThreads.parentThreadId),
        isNull(juniorThreads.actorIdentityId),
      ),
    );
}
