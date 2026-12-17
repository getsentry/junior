import { Inbox } from "lucide-react";
import {
  createContext,
  use,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { ThreadReportEvent } from "@sentry/junior/api/schema";

import { Button } from "../components/ui/button";
import { questionWaits, useThreadQuestions } from "../threads/threadQuestions";
import { scrollRootFor } from "../threads/transcriptScrollRoot";

export type WaitingQuestion = {
  itemId: string;
  turnId?: string | undefined;
};

export function useWaitingQuestions(
  threadId: string | undefined,
  events: readonly ThreadReportEvent[] | undefined,
): WaitingQuestion[] {
  const { asks, query } = useThreadQuestions(
    threadId,
    threadId ? events : undefined,
  );
  const questions = query.isPlaceholderData ? undefined : query.data?.questions;
  return useMemo(
    () =>
      asks.flatMap((ask) => {
        const question = questions?.find(
          (entry) => entry.id === ask.questionId,
        );
        return question && questionWaits(question)
          ? [{ itemId: ask.itemId, turnId: question.turnId }]
          : [];
      }),
    [asks, questions],
  );
}

export function createQuestionsInViewStore() {
  const shown = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    shows: (id: string) => shown.has(id),
    set(id: string, inView: boolean) {
      if (shown.has(id) === inView) return;
      if (inView) shown.add(id);
      else shown.delete(id);
      version += 1;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}

export const QuestionsInView = createContext<
  ReturnType<typeof createQuestionsInViewStore> | undefined
>(undefined);

const IN_VIEW_THRESHOLDS = Array.from({ length: 21 }, (_, step) => step / 20);

export function useQuestionInViewRef(itemId: string, waiting: boolean) {
  const store = use(QuestionsInView);
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node || !store || !waiting) return;
      const root = scrollRootFor(node);
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries.at(-1);
          if (!entry) return;
          const paneHeight = entry.rootBounds?.height ?? Infinity;
          store.set(
            itemId,
            entry.intersectionRatio > 0.98 ||
              entry.intersectionRect.height >= paneHeight * 0.8,
          );
        },
        {
          root: root instanceof HTMLElement ? root : null,
          threshold: IN_VIEW_THRESHOLDS,
        },
      );
      observer.observe(node);
      return () => {
        observer.disconnect();
        store.set(itemId, false);
      };
    },
    [itemId, store, waiting],
  );
}

export function WaitingQuestionsPill(props: {
  onShow(question: WaitingQuestion): void;
  questions: readonly WaitingQuestion[];
  store: ReturnType<typeof createQuestionsInViewStore>;
}) {
  const { store } = props;
  useSyncExternalStore(store.subscribe, store.version, store.version);
  const next = props.questions.find(
    (question) => !store.shows(question.itemId),
  );
  if (!next) return null;
  const count = props.questions.length;
  const label = `${count} ${count === 1 ? "question" : "questions"} waiting`;
  return (
    <Button
      className="pointer-events-auto h-8 -translate-y-full gap-1.5 rounded-full pl-3 pr-3.5 text-xs shadow-[0_4px_16px_rgba(0,0,0,0.12)]"
      onClick={() => props.onShow(next)}
      variant="outline"
    >
      <Inbox
        aria-hidden="true"
        className="text-dashboard-accent-text"
        size={14}
        strokeWidth={2}
      />
      {label}
    </Button>
  );
}
