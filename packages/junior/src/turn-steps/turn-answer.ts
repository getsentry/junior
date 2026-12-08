// Main's answer reminder on a gated core Turn: when its model stops with text
// and the Turn has no answer yet, one reminder asks it to call an answer tool.
// The rule reads only the Turn's history, so a retried or resumed step and
// the next step's prompt decide the same.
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
import { findTurnRequester } from "./requester";
import { readTurnConversation } from "./turn-behavior";
import type { TurnContextDeps } from "./turn-context";

const LOAD_TIMEOUT_MS = 5_000;

/**
 * Whether a gated Turn whose messages are `turnMessages` gets the reminder:
 * its last message is a text stop, it has no answer, and it had no reminder.
 */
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

/** A gated Turn's `onTextStop`: it continues when it gets the reminder. */
export function answerTextStop(
  deps: Pick<TurnContextDeps, "executor">,
  turnId: string,
): NonNullable<StepTools["onTextStop"]> {
  return async (reply) => {
    const committed = await loadTurnAgentHistory(deps, turnId);
    const messages = [...committed, reply];
    // A step after the Turn's own text stop carries the reminder in its
    // prompt, which commits only with `reply`.
    if (!endsWithTextStop(committed) && answerReminderDue(messages)) {
      logWarn("agent.turn.answer.reminded", {});
      return "continue";
    }
    return "complete";
  };
}

/**
 * The reminder after a gated Turn's text stop. Only a later step of a Turn
 * can start after its own text reply, so the loader runs only then.
 */
export function answerReminderFragment(deps: TurnContextDeps) {
  return fragment("answer-reminder", {
    enabled: ({ turn, history }) =>
      turn.stepSeq > 0 && endsWithTextStop(history),
    loader: loader(
      "answer-reminder",
      async ({ turn }) => {
        const requester = await findTurnRequester(deps, turn);
        const { behavior } = await readTurnConversation(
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
