import { logWarn } from "@/chat/logging";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  isMissingAnswerReminder,
  MISSING_ANSWER_REMINDER,
  readTurnAnswer,
} from "@/chat/turn-answer";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { StepTools } from "@/core/tool";
import { findTurnRequester } from "@/turn-records/requester";
import { readTurnThread } from "@/turn-records/turn-behavior";
import type { TurnContextDeps } from "./turn-context";

const LOAD_TIMEOUT_MS = 5_000;

export function answerReminderDue(turnMessages: readonly PiMessage[]): boolean {
  return (
    endsWithTextStop(turnMessages) &&
    !readTurnAnswer(turnMessages) &&
    !turnMessages.some(isMissingAnswerReminder)
  );
}

function endsWithTextStop(messages: readonly PiMessage[]): boolean {
  const last = messages.at(-1);
  return last?.role === "assistant" && last.stopReason === "stop";
}

export function answerTextStop(
  deps: Pick<TurnContextDeps, "executor">,
  turnId: string,
): NonNullable<StepTools["onTextStop"]> {
  return async (reply) => {
    const committed = await loadTurnAgentHistory(deps, turnId);
    const messages = [...committed, reply];
    if (!endsWithTextStop(committed) && answerReminderDue(messages)) {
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
        return (
          behavior.gated &&
          answerReminderDue(await loadTurnAgentHistory(deps, turn.turnId))
        );
      },
      { timeoutMs: LOAD_TIMEOUT_MS },
    ),
    format: (due) =>
      due
        ? {
            role: "user" as const,
            content: [{ type: "text" as const, text: MISSING_ANSWER_REMINDER }],
          }
        : skip("The Turn has an answer or had its reminder"),
  });
}
