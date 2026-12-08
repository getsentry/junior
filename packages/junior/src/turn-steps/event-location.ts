// Main reads an Event Turn's Location when its worker runs
// (chat/task-execution/conversation-turn.ts:372-394), so a Conversation that
// moves while its Events wait answers in its new place. Ingress reads the
// Location when the Event arrives, so the Turn's first step reads it again.
import type { AppContext } from "@/app/context-types";
import type { EngineContext } from "@/core/engine-context";
import { setUnreadInputDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { eventDestinations, withDestinationKey } from "./input-destinations";
import { inputSource } from "./input-source";
import { readsFirstTurnInputs } from "./requester";

/**
 * At the step that reads a Turn's first inputs, points its Event inputs at
 * the Conversation's Location now, such as a thread that "Continue here"
 * moved it to while the Events waited.
 */
export async function refreshEventDestinations(
  app: Pick<AppContext, "stores">,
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
    app.stores.conversations,
    turn.conversationId,
  );
  await setUnreadInputDestination(
    { executor },
    events.map(({ inputId }) => inputId),
    withDestinationKey(destination),
    answerDestinations ? { answerDestinations } : {},
  );
}
