// Every read that holds an item shows the viewer's actions on it from the
// mutation cache, from the moment an action starts until the read has the
// server's state. A failed action drops out, so each read rolls back with
// nothing to undo.
import { useCallback, useMemo } from "react";
import { useMutationState } from "@tanstack/react-query";
import type {
  ConversationQuestion,
  ConversationQuestionsReport,
  InboxItemPayload,
} from "@sentry/junior/api/schema";

import { useDashboardCoreData } from "../api";
import type { ConversationSnapshot } from "../conversations/queries";
import {
  closesItem,
  INBOX_ITEM_ACTION_KEY,
  inboxItemActionState,
  type InboxItemActionState,
} from "./queries";

/** The viewer's Inbox item actions, oldest first. */
function useViewerItemActions(): readonly InboxItemActionState[] {
  // `select` reads only the mutation, and the results share structure, so
  // the list keeps its identity until an action changes.
  const actions = useMutationState({
    filters: { mutationKey: INBOX_ITEM_ACTION_KEY },
    select: inboxItemActionState,
  });
  return useMemo(
    () => actions.filter((action) => action !== undefined),
    [actions],
  );
}

/** Whether reads show the action's item as closed. */
function showsClosed(action: InboxItemActionState): boolean {
  if (action.status === "pending") return closesItem(action.body);
  return action.status === "success" && action.result?.item.status !== "open";
}

function lastActionOn(
  actions: readonly InboxItemActionState[],
  id: string | undefined,
): InboxItemActionState | undefined {
  return actions.filter((action) => action.id === id).at(-1);
}

/**
 * The ids of the items that a viewer's action closes, while it runs and
 * after it succeeds. A list read can still hold them as open.
 */
export function useClosedByViewerInboxItemIds(): ReadonlySet<string> {
  const actions = useViewerItemActions();
  return useMemo(
    () => new Set(actions.filter(showsClosed).map((action) => action.id)),
    [actions],
  );
}

/**
 * Show an item as closed from the moment the viewer's action that closes it
 * starts: with the viewer's answer or dismiss while it runs, and as the
 * server returned it after it succeeds.
 */
export function useClosingInboxItem(item: InboxItemPayload): InboxItemPayload {
  const actions = useViewerItemActions();
  const viewer = useDashboardCoreData().data?.me.user;
  const last = lastActionOn(actions, item.id);
  if (item.status !== "open" || !last || !showsClosed(last)) return item;
  if (last.result) return last.result.item;
  if (!viewer) return item;
  // The dashboard shows a person by email and name, not by `userId`.
  const closer = {
    avatarUrl: viewer.avatarUrl || undefined,
    displayName: viewer.name?.trim() || undefined,
    email: viewer.email,
    userId: "",
  };
  const { body } = last;
  return {
    ...item,
    ...(body.action === "submit"
      ? { answer: { ...body.answer, requestId: item.id }, answeredBy: closer }
      : undefined),
    closedAt: new Date(last.submittedAt).toISOString(),
    closedBy: closer,
    status: body.action === "dismiss" ? "dismissed" : "done",
  };
}

function closedQuestion(
  question: ConversationQuestion,
  action: InboxItemActionState,
): ConversationQuestion {
  const closedAt =
    action.result?.item.closedAt ?? new Date(action.submittedAt).toISOString();
  return {
    ...question,
    closedAt,
    ...(action.body.action === "submit"
      ? {
          answer: { ...action.body.answer, requestId: action.id },
          answeredAt: closedAt,
        }
      : undefined),
  };
}

/**
 * Return a `select` for one Conversation's questions read that shows each
 * question that a viewer's action closes as closed, until the read has it.
 */
export function useClosingQuestions(conversationId: string | undefined) {
  const actions = useViewerItemActions();
  const closing = useMemo(
    () =>
      actions.filter(
        (action) =>
          showsClosed(action) &&
          action.question?.conversationId === conversationId,
      ),
    [actions, conversationId],
  );
  return useCallback(
    <T extends ConversationQuestionsReport>(report: T): T => {
      if (closing.length === 0) return report;
      return {
        ...report,
        questions: report.questions.map((question) => {
          const action = closing
            .filter((entry) => entry.question?.id === question.id)
            .at(-1);
          return action && !question.closedAt
            ? closedQuestion(question, action)
            : question;
        }),
      };
    },
    [closing],
  );
}

/**
 * The viewer's last action on an item, when it failed: its error, and its
 * answer when it was one, so the form shows them again. The form leaves
 * while the action runs, so it cannot keep them itself.
 */
export function useFailedInboxItemAction(id: string) {
  const last = lastActionOn(useViewerItemActions(), id);
  if (!last?.error) return undefined;
  return {
    error: last.error,
    ...(last.body.action === "submit"
      ? { answer: last.body.answer }
      : undefined),
  };
}

/**
 * Whether an answer of the viewer starts a Turn in this Conversation that
 * the snapshot does not show yet: the answer is in flight, the snapshot
 * started its mailbox read before the server answered, or the mailbox still
 * holds the answer. The server puts the answer in the mailbox before it
 * answers, and a Turn takes it out only after the Turn starts.
 */
export function useAnswerAwaitsTurn(
  conversationId: string,
  snapshot:
    | Pick<ConversationSnapshot, "mailbox" | "mailboxReadAtMs">
    | undefined,
): boolean {
  return useViewerItemActions().some((action) => {
    if (!action.turnConversationIds?.includes(conversationId)) return false;
    if (action.status === "pending") return true;
    if (action.status !== "success" || !action.result) return false;
    return (
      (snapshot?.mailboxReadAtMs ?? 0) <= action.result.acceptedAtMs ||
      Boolean(
        snapshot?.mailbox?.messages.some(
          (message) => message.reviewItemChange?.reviewItemId === action.id,
        ),
      )
    );
  });
}
