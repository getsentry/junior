import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { TurnStartFacts } from "@/core/turn/started";
import type { ClaimedTurn } from "@/core/turn/state";
import { inputSource } from "./input-source";
import {
  readInputMessage,
  type InputMessage,
} from "@/core/turn/input-messages";
import { mapBounded } from "@/fan-out";
import type { HostEngineContext } from "./engine-context";
import { legacyInputMessage, withMessageAuthor } from "./input-message";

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
