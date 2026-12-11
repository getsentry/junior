import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { use, useMemo } from "react";
import {
  THREAD_QUESTIONS_MAX_IDS,
  threadQuestionsReportSchema,
  inboxItemQuestion,
  type ThreadQuestion,
  type ThreadReportEvent,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";

import { TranscriptEvents } from "../inbox/InboxItemTurnMessage";
import {
  inboxItemAskFromToolCall,
  type InboxItemAsk,
} from "../inbox/inboxItemFormat";
import { useClosingQuestions } from "../inbox/viewerItemActions";
import { revalidatedJsonQuery } from "../revalidation";
import { threadSideReadQueryKey } from "./threadSideReads";
import { threadDetailQueryOptions } from "./queries";

/** The asks that the loaded tool calls of a transcript added, in order. */
export function transcriptAsks(
  events: readonly ThreadReportEvent[] | undefined,
): InboxItemAsk[] {
  return (events ?? []).flatMap((event) =>
    event.data.type === "tool_calls"
      ? event.data.calls.flatMap((call) => {
          const ask = inboxItemAskFromToolCall(call);
          return ask ? [ask] : [];
        })
      : [],
  );
}

/**
 * Read the questions of the asks in a Conversation's loaded events. It reads
 * only those questions, up to the newest `THREAD_QUESTIONS_MAX_IDS`,
 * so a long Conversation reads no more. Callers with the same events share
 * one read, and a detail change refreshes it.
 */
export function useThreadQuestions(
  conversationId: string | undefined,
  events: readonly ThreadReportEvent[] | undefined,
) {
  const asks = useMemo(() => transcriptAsks(events), [events]);
  const ids = useMemo(
    () =>
      [...new Set(asks.map((ask) => ask.questionId))].slice(
        -THREAD_QUESTIONS_MAX_IDS,
      ),
    [asks],
  );
  const select = useClosingQuestions(conversationId);
  const query = useQuery({
    enabled: Boolean(conversationId) && ids.length > 0,
    // A new ask changes the ids. The cards keep the last read until the
    // next one lands, so they do not blank.
    placeholderData: keepPreviousData,
    queryFn: revalidatedJsonQuery(
      threadQuestionsReportSchema,
      `/api/conversations/${encodeURIComponent(conversationId ?? "")}/questions?${new URLSearchParams({ ids: ids.join(",") })}`,
    ),
    queryKey: [
      ...threadSideReadQueryKey(conversationId ?? "", "questions"),
      ids.join(","),
    ],
    retry: false,
    select,
  });
  return { asks, query };
}

/**
 * Read the question of the item that a loaded tool call of the Conversation
 * added. In the transcript it reads the loaded events; elsewhere, such as
 * the queue above the composer, the cached detail. `unavailable` is true
 * when no loaded tool call added the item, or the viewer cannot read its
 * question.
 */
export function useAskedQuestion(
  conversationId: string,
  itemId: string,
): { question?: ThreadQuestion; unavailable: boolean } {
  const transcriptEvents = use(TranscriptEvents);
  const detailEvents = useQuery({
    ...threadDetailQueryOptions(conversationId),
    enabled: false,
  }).data?.events;
  const { asks, query } = useThreadQuestions(
    conversationId,
    transcriptEvents ?? detailEvents,
  );
  const ask = asks.find((entry) => entry.itemId === itemId);
  const question = ask
    ? query.data?.questions.find((entry) => entry.id === ask.questionId)
    : undefined;
  const settled = query.data !== undefined && !query.isPlaceholderData;
  return {
    ...(question ? { question } : undefined),
    // A failed refetch keeps the last read, so the card stays.
    unavailable: !ask || (!question && (query.isError || settled)),
  };
}

/**
 * True while a question waits for an answer: it has a form and has not
 * closed. It waits on anyone who can see it.
 */
export function questionWaits(question: ThreadQuestion): boolean {
  return !question.closedAt && Boolean(inboxItemQuestion(question.request));
}

/**
 * Build the item of an open question for the Inbox item actions, which act
 * on the item. The question carries the viewer's rights on it. The fields
 * that only the item has, such as assignees, hold placeholders.
 */
export function openQuestionItem(
  question: ThreadQuestion,
  ask: { conversationId: string; itemId: string },
): InboxItemPayload {
  return {
    assignedToEveryone: question.assignedToEveryone ?? false,
    assignees: [],
    body: question.body,
    canAct: question.canAct ?? false,
    canAnswer: question.canAnswer ?? false,
    canTake: false,
    conversationIds: [ask.conversationId],
    createdAt: question.createdAt,
    id: ask.itemId,
    kind: "action",
    owner: { id: ask.conversationId, kind: "conversation" },
    rootConversationId: ask.conversationId,
    status: "open",
    subject: { id: question.id, kind: "question" },
    title: question.title,
    updatedAt: question.updatedAt,
    visibility: "private",
    ...(question.mentions ? { mentions: question.mentions } : undefined),
    ...(question.request ? { request: question.request } : undefined),
    ...(question.turnId ? { addedByTurnId: question.turnId } : undefined),
  };
}
