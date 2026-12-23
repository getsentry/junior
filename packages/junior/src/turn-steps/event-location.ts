import type { ThreadsContext } from "@/threads/context";
import type { EngineContext } from "@/core/engine-context";
import { setUnreadInputDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  eventDestinations,
  withDestinationKey,
} from "@/turn-inputs/input-destinations";
import { inputSource } from "@/turn-records/input-source";
import { readsFirstTurnInputs } from "@/turn-records/requester";

export async function refreshEventDestinations(
  app: Pick<ThreadsContext, "stores">,
  { executor }: Pick<EngineContext, "executor">,
  turn: ClaimedTurn,
  inputs: readonly UnreadInput[],
): Promise<void> {
  const events = inputs.filter(
    (input) => inputSource(input.source).kind === "event",
  );
  if (
    events.length === 0 ||
    !(await readsFirstTurnInputs({ executor }, turn, inputs))
  ) {
    return;
  }
  const { destination, answerDestinations } = await eventDestinations(
    app.stores.threads,
    turn.threadId,
  );
  await setUnreadInputDestination(
    { executor },
    events.map(({ inputId }) => inputId),
    withDestinationKey(destination),
    answerDestinations ? { answerDestinations } : {},
  );
}
