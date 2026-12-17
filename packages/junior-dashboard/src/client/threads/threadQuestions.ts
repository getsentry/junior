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

export function useThreadQuestions(
  threadId: string | undefined,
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
  const select = useClosingQuestions(threadId);
  const query = useQuery({
    enabled: Boolean(threadId) && ids.length > 0,
    placeholderData: keepPreviousData,
    queryFn: revalidatedJsonQuery(
      threadQuestionsReportSchema,
      `/api/threads/${encodeURIComponent(threadId ?? "")}/questions?${new URLSearchParams({ ids: ids.join(",") })}`,
    ),
    queryKey: [
      ...threadSideReadQueryKey(threadId ?? "", "questions"),
      ids.join(","),
    ],
    retry: false,
    select,
  });
  return { asks, query };
}

export function useAskedQuestion(
  threadId: string,
  itemId: string,
): { question?: ThreadQuestion; unavailable: boolean } {
  const transcriptEvents = use(TranscriptEvents);
  const detailEvents = useQuery({
    ...threadDetailQueryOptions(threadId),
    enabled: false,
  }).data?.events;
  const { asks, query } = useThreadQuestions(
    threadId,
    transcriptEvents ?? detailEvents,
  );
  const ask = asks.find((entry) => entry.itemId === itemId);
  const question = ask
    ? query.data?.questions.find((entry) => entry.id === ask.questionId)
    : undefined;
  const settled = query.data !== undefined && !query.isPlaceholderData;
  return {
    ...(question ? { question } : undefined),
    unavailable: !ask || (!question && (query.isError || settled)),
  };
}

export function questionWaits(question: ThreadQuestion): boolean {
  return !question.closedAt && Boolean(inboxItemQuestion(question.request));
}

export function openQuestionItem(
  question: ThreadQuestion,
  ask: { threadId: string; itemId: string },
): InboxItemPayload {
  return {
    assignedToEveryone: question.assignedToEveryone ?? false,
    assignees: [],
    body: question.body,
    canAct: question.canAct ?? false,
    canAnswer: question.canAnswer ?? false,
    canTake: false,
    needsViewer: false,
    threadIds: [ask.threadId],
    createdAt: question.createdAt,
    id: ask.itemId,
    kind: "action",
    owner: { id: ask.threadId, kind: "conversation" },
    rootThreadId: ask.threadId,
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
