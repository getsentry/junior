import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { juniorThreads } from "@/db/schema";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { projectThreadMessages } from "@/threads/message-projection";
import { turnStartedKey } from "@/threads/turn-keys";
import { latestThreadMessageSeq } from "@/chat/services/thread-memory";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { inputSource } from "./input-source";
import { compat__personMessageId } from "./compat__message-id";
import { readsFirstTurnInputs } from "./requester";
import type { HostEngineContext } from "./engine-context";

export async function writeTurnStarted(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: ClaimedTurn,
  inputs: UnreadInput[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) {
    return;
  }
  await createSqlThreadEventStore(executor, state).append(turn.threadId, [
    {
      idempotencyKey: turnStartedKey(turn.turnId),
      createdAtMs: Date.now(),
      data: {
        type: "turn_started",
        turnId: turn.turnId,
        inputMessageIds: inputs.map(compat__personMessageId),
        surface: await turnSurface({ executor }, turn.turnId),
        ...(await threadContextCursor(
          { executor, state },
          turn.threadId,
          inputs,
        )),
      },
    },
  ]);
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

async function threadContextCursor(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  inputs: UnreadInput[],
): Promise<{ threadContextThroughSeq?: number }> {
  const later = new Set(
    inputs
      .filter((input) => inputSource(input.source).kind !== "slack")
      .map(compat__personMessageId),
  );
  const history = await createSqlThreadEventStore(
    executor,
    state,
  ).loadMessageHistory(threadId);
  const seq = latestThreadMessageSeq({
    messages: projectThreadMessages(history).filter(
      (message) => !later.has(message.id),
    ),
  });
  return seq === undefined ? {} : { threadContextThroughSeq: seq };
}

async function turnSurface(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<"slack" | "api"> {
  const destination = await findTurnDestination({ executor }, turnId);
  return destination?.["platform"] === "slack" ? "slack" : "api";
}
