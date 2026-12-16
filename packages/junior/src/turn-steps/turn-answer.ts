import { logWarn } from "@/chat/logging";
import type { PiMessage } from "@/core/model/pi-messages";
import { answerReminder } from "@/chat/turn-answer";
import type { TurnBehavior } from "@/threads/kind-behavior";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { StepTools } from "@/core/tool";
import { findTurnRequester } from "./requester";
import { readTurnThread } from "./turn-behavior";
import type { TurnContextDeps } from "./turn-context";

const LOAD_TIMEOUT_MS = 5_000;

function endsWithTextStop(messages: readonly PiMessage[]): boolean {
  const last = messages.at(-1);
  return last?.role === "assistant" && last.stopReason === "stop";
}

export function answerTextStop(
  deps: Pick<TurnContextDeps, "executor">,
  turnId: string,
  behavior: TurnBehavior,
): NonNullable<StepTools["onTextStop"]> {
  return async (reply) => {
    const committed = await loadTurnAgentHistory(deps, turnId);
    const messages = [...committed, reply];
    // A step after the Turn's own text stop carries the reminder in its
    // prompt, which commits only with `reply`.
    if (!endsWithTextStop(committed) && answerReminder(messages, behavior)) {
      logWarn("agent.turn.answer.reminded", {});
      return "continue";
    }
    return "complete";
  };
}

export function answerReminderFragment(deps: TurnContextDeps) {
  return fragment("answer-reminder", {
    enabled: ({ turn, history }) =>
      turn.stepSeq > 0 && endsWithTextStop(history),
    loader: loader(
      "answer-reminder",
      async ({ turn }) => {
        const requester = await findTurnRequester(deps, turn);
        const { behavior } = await readTurnThread(
          deps,
          turn,
          requester.requester,
        );
        return behavior.gated
          ? answerReminder(
              await loadTurnAgentHistory(deps, turn.turnId),
              behavior,
            )
          : undefined;
      },
      { timeoutMs: LOAD_TIMEOUT_MS },
    ),
    format: (due) =>
      due
        ? {
            role: "user" as const,
            content: [{ type: "text" as const, text: due }],
          }
        : skip("The Turn has an answer or had its reminder"),
  });
}
