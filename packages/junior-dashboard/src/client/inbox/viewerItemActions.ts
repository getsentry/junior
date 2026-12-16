import { useCallback, useMemo } from "react";
import { useMutationState } from "@tanstack/react-query";
import type {
  ThreadQuestion,
  ThreadQuestionsReport,
  InboxItemPayload,
} from "@sentry/junior/api/schema";

import { useDashboardCoreData } from "../api";
import type { ThreadSnapshot } from "../threads/queries";
import {
  closesItem,
  INBOX_ITEM_ACTION_KEY,
  inboxItemActionState,
  type InboxItemActionState,
} from "./queries";

function useViewerItemActions(): readonly InboxItemActionState[] {
  const actions = useMutationState({
    filters: { mutationKey: INBOX_ITEM_ACTION_KEY },
    select: inboxItemActionState,
  });
  return useMemo(
    () => actions.filter((action) => action !== undefined),
    [actions],
  );
}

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

export function useClosedByViewerInboxItemIds(): ReadonlySet<string> {
  const actions = useViewerItemActions();
  return useMemo(
    () => new Set(actions.filter(showsClosed).map((action) => action.id)),
    [actions],
  );
}

export function useClosingInboxItem(item: InboxItemPayload): InboxItemPayload {
  const actions = useViewerItemActions();
  const viewer = useDashboardCoreData().data?.me.user;
  const last = lastActionOn(actions, item.id);
  if (item.status !== "open" || !last || !showsClosed(last)) return item;
  if (last.result) return last.result.item;
  if (!viewer) return item;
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
  question: ThreadQuestion,
  action: InboxItemActionState,
): ThreadQuestion {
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

export function useClosingQuestions(threadId: string | undefined) {
  const actions = useViewerItemActions();
  const closing = useMemo(
    () =>
      actions.filter(
        (action) =>
          showsClosed(action) && action.question?.threadId === threadId,
      ),
    [actions, threadId],
  );
  return useCallback(
    <T extends ThreadQuestionsReport>(report: T): T => {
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

export function useAnswerAwaitsTurn(
  threadId: string,
  snapshot: Pick<ThreadSnapshot, "mailbox" | "mailboxReadAtMs"> | undefined,
): boolean {
  return useViewerItemActions().some((action) => {
    if (!action.turnConversationIds?.includes(threadId)) return false;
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
