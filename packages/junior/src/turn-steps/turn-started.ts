import type { UnreadInput } from "@/core/turn/inbox";
import type { TurnStartFacts } from "@/core/turn/started";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  readInputMessage,
  type InputMessage,
} from "@/core/turn/input-messages";
import { mapBounded } from "@/fan-out";
import type { HostEngineContext } from "@/turn-records/scheduling";
import {
  legacyInputMessage,
  withMessageAuthor,
} from "@/turn-records/input-message";

export async function turnStartFacts(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  inputs: readonly UnreadInput[],
): Promise<TurnStartFacts> {
  const legacyInputMessages = await legacyInputMessagesOf(
    { executor, state },
    turn.threadId,
    inputs,
  );
  return { legacyInputMessages };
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
