import { and, eq, isNotNull, isNull } from "drizzle-orm";
import {
  nextDetailVersion,
  touchThreadDetail,
} from "@/threads/sql/detail-version";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { recordInputParticipants } from "@/threads/sql/history";
import { projectInputMessages } from "@/threads/sql/input-messages";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import { turnStartedKey, type TurnStartFacts } from "@/core/turn/started";
import type { ClaimedTurn } from "@/core/turn/state";
import { inputSource } from "./input-source";
import {
  readInputMessage,
  type InputMessage,
} from "@/core/turn/input-messages";
import { mapBounded } from "@/fan-out";
import type { HostEngineContext } from "./engine-context";
import {
  inputMessageId,
  legacyInputMessage,
  withMessageAuthor,
} from "./input-message";
import { readsFirstTurnInputs } from "./requester";

export async function turnStartFacts(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  inputs: readonly UnreadInput[],
): Promise<TurnStartFacts> {
  const [destination, legacyInputMessages] = await Promise.all([
    findTurnDestination({ executor }, turn.turnId),
    legacyInputMessagesOf({ executor, state }, turn.threadId, inputs),
  ]);
  return {
    surface: destination?.["platform"] === "slack" ? "slack" : "api",
    laterInputIds: new Set(
      inputs
        .filter((input) => inputSource(input.source).kind !== "slack")
        .map((input) => input.inputId),
    ),
    legacyInputMessages,
  };
}

async function legacyInputMessagesOf(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  inputs: readonly UnreadInput[],
): Promise<Map<string, InputMessage>> {
  const legacy = inputs.filter((input) => !readInputMessage(input.payload));
  return new Map(
    await mapBounded(
      legacy,
      async (input) =>
        [
          input.inputId,
          await withMessageAuthor({ state }, executor, {
            threadId,
            message: legacyInputMessage(input),
            nowMs: input.sentAt.getTime(),
          }),
        ] as const,
    ),
  );
}

export async function projectTakenInputMessages(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "threadId">,
  inputs: readonly UnreadInput[],
): Promise<void> {
  await executor.transaction(() =>
    projectInputMessages(executor, turn.threadId, inputs.map(inputMessageId)),
  );
}

export async function recordTurnStarters(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  inputs: UnreadInput[],
): Promise<void> {
  await executor.transaction(async () => {
    if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) {
      return;
    }
    const [started] = await executor
      .db()
      .select({ createdAt: juniorThreadEvents.createdAt })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, turn.threadId),
          eq(juniorThreadEvents.idempotencyKey, turnStartedKey(turn.turnId)),
        ),
      )
      .limit(1);
    if (!started) {
      return;
    }
    await recordInputParticipants(
      executor,
      turn.threadId,
      inputs.map(inputMessageId),
      started.createdAt,
    );
    await setChildActor({ executor }, turn.threadId, inputs[0]);
    await touchThreadDetail(executor.db(), [turn.threadId]);
  });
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
