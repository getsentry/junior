import {
  useImperativeHandle,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { ThreadMailboxMessage } from "./threadOutbox";
import { ArrowDown } from "lucide-react";

import type { ThreadTranscript, TranscriptViewSubagentPart } from "../types";
import { EmptyTelemetry } from "../components/EmptyTelemetry";
import { Button } from "../components/ui/button";
import { cn } from "../styles";
import {
  ThreadTranscriptView,
  TranscriptAskRevealContext,
  TranscriptShowRowContext,
  type TranscriptAskReveal,
} from "./ThreadTranscript";
import { ThreadEventLog } from "./ThreadEventLog";
import {
  TranscriptJumpToLatestContext,
  transcriptBottomVersion,
  transcriptJuniorMessageVersion,
  useAutoLoadHistoryPage,
  usePinnedTranscriptBottom,
  type ShowTranscriptRow,
} from "./transcriptBottomPinning";
import type { TranscriptViewMode } from "./transcriptRenderModel";
import {
  useTranscriptReadReporter,
  type TranscriptUnreadRange,
} from "./transcriptReadPosition";
import { TranscriptSearchProvider } from "./transcriptSearch";
import { TranscriptEvents } from "../inbox/InboxItemTurnMessage";
import { TranscriptShowQuestion } from "./TranscriptAnswerLinks";
import {
  QuestionsInView,
  createQuestionsInViewStore,
  useWaitingQuestions,
  WaitingQuestionsPill,
  type WaitingQuestion,
} from "../inbox/WaitingQuestions";
import type { TranscriptHistory } from "./transcriptAroundHistory";
import { useMessageLinkJump } from "./useMessageLinkJump";
import {
  TurnContextPanelProvider,
  type TurnContextPanel,
} from "./TranscriptTurnContextView";

export function Transcript(props: {
  hasPreviousPage?: boolean;
  historyError?: Error | null;
  historyVersion?: string;
  live?: boolean;
  lastReadSeq?: number | undefined;
  linkedMessageId?: string | undefined;
  linkedRowSeq?: number | undefined;
  loadingPreviousPage?: boolean;
  newerHistory?: TranscriptHistory["newer"] | undefined;
  pinRequestVersion?: number;
  onLoadPreviousPage?: () => void;
  onRead?: ((seq: number) => void) | undefined;
  onShowQuestion?(question: WaitingQuestion): void;
  readEngaged?: boolean;
  onSelectedEventSeqChange?(seq: number | undefined): void;
  pendingMessages?: readonly ThreadMailboxMessage[] | undefined;
  responding?: boolean;
  revealAsk?: TranscriptAskReveal | undefined;
  revealSeq?: number | undefined;
  showRowRef?: Ref<ShowTranscriptRow>;
  search?: string;
  searchMatch?: number;
  onSearchMatches?(count: number, prepended: number): void;
  selectedEventSeq?: number | undefined;
  onOpenSubagentTranscript?: (args: {
    part: TranscriptViewSubagentPart;
    conversation: ThreadTranscript;
  }) => void;
  transcript?: ThreadTranscript | undefined;
  turnContextPanel?: TurnContextPanel;
  startAtLink?: boolean;
  startAtUnread?: boolean;
  unread?: TranscriptUnreadRange | undefined;
  view?: TranscriptViewMode;
}) {
  const view = props.view ?? "rich";
  const search = props.search ?? "";
  const historyLabel = view === "raw" ? "events" : "messages";
  const redacted = props.transcript?.eventHistory.status === "redacted";
  const bottomPinning = usePinnedTranscriptBottom({
    threadId: props.transcript?.threadId,
    enabled: props.live ?? false,
    endsAtLatest: !props.newerHistory,
    historyVersion: props.historyVersion ?? "empty",
    juniorMessageVersion: transcriptJuniorMessageVersion(props.transcript),
    pinRequestVersion: props.pinRequestVersion,
    startAtLink: props.startAtLink,
    startAtUnread: view === "rich" && props.startAtUnread,
    view,
    versions: {
      rich: transcriptBottomVersion(props.transcript, "rich"),
      raw: transcriptBottomVersion(props.transcript, "raw"),
    },
  });

  const { revealAsk } = props;
  const { showRow } = bottomPinning;
  useImperativeHandle(props.showRowRef, () => showRow, [showRow]);
  const linkSeq = useMessageLinkJump({
    content: bottomPinning.contentElement,
    events: props.transcript?.events,
    link:
      view !== "rich"
        ? undefined
        : props.linkedMessageId !== undefined
          ? { message: props.linkedMessageId }
          : props.linkedRowSeq !== undefined
            ? { event: props.linkedRowSeq }
            : undefined,
    showRow,
  });
  const askReveal = useMemo(
    () => (revealAsk ? { ...revealAsk, showRow } : undefined),
    [revealAsk, showRow],
  );
  const showQuestion = props.onShowQuestion;
  const waitingQuestions = useWaitingQuestions(
    showQuestion && view === "rich" ? props.transcript?.threadId : undefined,
    props.transcript?.events,
  );
  const [questionsInView] = useState(createQuestionsInViewStore);

  useTranscriptReadReporter({
    content: bottomPinning.contentElement,
    engaged: props.readEngaged,
    lastReadSeq: props.lastReadSeq,
    onRead: props.onRead,
    paused: view !== "rich" || search.trim().length > 0,
  });
  const loadPreviousPage = () => props.onLoadPreviousPage?.();
  const previousPageRef = useAutoLoadHistoryPage({
    edge: "top",
    enabled: Boolean(
      props.onLoadPreviousPage &&
      props.hasPreviousPage &&
      !props.loadingPreviousPage &&
      !props.historyError,
    ),
    historyVersion: props.historyVersion ?? "empty",
    onLoad: loadPreviousPage,
  });
  const newer = props.newerHistory;
  const newerPageRef = useAutoLoadHistoryPage({
    edge: "bottom",
    enabled: Boolean(newer && !newer.loading && !newer.error),
    historyVersion: props.historyVersion ?? "empty",
    onLoad: () => newer?.load(),
  });
  const jumpToLatest = () => {
    newer?.showLatest();
    bottomPinning.jumpToBottom();
  };

  if (!props.transcript) {
    return (
      <EmptyTelemetry>
        No transcript is available for this thread.
      </EmptyTelemetry>
    );
  }

  return (
    <TranscriptSearchProvider
      match={props.searchMatch}
      onMatches={props.onSearchMatches}
      query={search}
    >
      <div
        className="grid min-w-0 [overflow-anchor:none]"
        ref={bottomPinning.contentRef}
      >
        {redacted ? (
          <div className="mb-2 min-w-0 break-words text-sm leading-relaxed text-dashboard-text-muted">
            Hidden because this thread is not public.
          </div>
        ) : null}
        {props.hasPreviousPage || props.loadingPreviousPage ? (
          <HistoryPageControl
            className="mb-3"
            label="Load earlier events"
            loading={props.loadingPreviousPage}
            onClick={loadPreviousPage}
            ref={previousPageRef}
          >
            {props.loadingPreviousPage
              ? `Loading earlier ${historyLabel}…`
              : `Show earlier ${historyLabel}`}
          </HistoryPageControl>
        ) : null}
        {props.historyError ? (
          <div
            aria-live="polite"
            className="mb-2 text-center font-sans text-xs text-amber-100/65"
          >
            Earlier events could not be loaded.
          </div>
        ) : null}
        {view === "raw" ? (
          <ThreadEventLog
            key={props.transcript.threadId}
            conversation={props.transcript}
            onSelectedSeqChange={props.onSelectedEventSeqChange}
            scrollAnchorKey={bottomPinning.scrollAnchorKey}
            selectedSeq={props.selectedEventSeq}
          />
        ) : (
          <TurnContextPanelProvider panel={props.turnContextPanel}>
            <TranscriptJumpToLatestContext value={jumpToLatest}>
              <TranscriptAskRevealContext value={askReveal}>
                <TranscriptShowRowContext value={showRow}>
                  <TranscriptShowQuestion value={showQuestion}>
                    <QuestionsInView value={questionsInView}>
                      <TranscriptEvents value={props.transcript.events}>
                        <ThreadTranscriptView
                          onOpenSubagentTranscript={
                            props.onOpenSubagentTranscript
                          }
                          conversation={props.transcript}
                          pendingMessages={props.pendingMessages}
                          responding={props.responding ?? props.live ?? false}
                          revealSeq={props.revealSeq ?? linkSeq}
                          scrollAnchorKey={bottomPinning.scrollAnchorKey}
                          unread={props.unread}
                        />
                      </TranscriptEvents>
                    </QuestionsInView>
                  </TranscriptShowQuestion>
                </TranscriptShowRowContext>
              </TranscriptAskRevealContext>
            </TranscriptJumpToLatestContext>
          </TurnContextPanelProvider>
        )}
        {newer ? (
          <>
            {newer.error ? (
              <div
                aria-live="polite"
                className="mt-2 text-center font-sans text-xs text-amber-100/65"
              >
                Newer events could not be loaded.
              </div>
            ) : null}
            <HistoryPageControl
              className="mb-12 mt-3"
              label="Load newer events"
              loading={newer.loading}
              onClick={newer.load}
              ref={newerPageRef}
            >
              {newer.loading
                ? `Loading newer ${historyLabel}…`
                : `Show newer ${historyLabel}`}
            </HistoryPageControl>
          </>
        ) : null}
        <div
          aria-hidden="true"
          className="h-px"
          ref={bottomPinning.anchorRef}
        />
        <div className="pointer-events-none sticky -bottom-2.5 z-20 flex h-0 justify-center gap-2 md:-bottom-5">
          {showQuestion && view === "rich" ? (
            <WaitingQuestionsPill
              onShow={showQuestion}
              questions={waitingQuestions}
              store={questionsInView}
            />
          ) : null}
          <JumpToLatestButton
            hasPendingUpdate={bottomPinning.hasPendingUpdate}
            onClick={jumpToLatest}
            visible={bottomPinning.showJumpToLatest}
          />
        </div>
      </div>
    </TranscriptSearchProvider>
  );
}

function HistoryPageControl(props: {
  children: ReactNode;
  className: string;
  label: string;
  loading?: boolean | undefined;
  onClick: () => void;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      className={cn("flex items-center gap-3", props.className)}
      ref={props.ref}
    >
      <span className="h-px min-w-4 flex-1 bg-dashboard-fill-strong" />
      <button
        aria-label={props.label}
        className="shrink-0 cursor-pointer border-0 bg-transparent px-1 py-0.5 font-sans text-xs font-medium text-dashboard-text-muted transition-colors hover:text-dashboard-text focus-visible:outline focus-visible:outline-1 focus-visible:outline-dashboard-focus/55 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={props.loading}
        onClick={props.onClick}
        title={props.label}
        type="button"
      >
        {props.children}
      </button>
      <span className="h-px min-w-4 flex-1 bg-dashboard-fill-strong" />
    </div>
  );
}

function JumpToLatestButton(props: {
  hasPendingUpdate: boolean;
  onClick: () => void;
  visible: boolean;
}) {
  if (!props.visible) return null;

  return (
    <Button
      variant="outline"
      aria-label={
        props.hasPendingUpdate ? "Jump to latest update" : "Jump to latest"
      }
      className="pointer-events-auto h-8 -translate-y-full gap-1.5 rounded-full pl-3 pr-3.5 text-xs shadow-[0_4px_16px_rgba(0,0,0,0.12)]"
      onClick={props.onClick}
    >
      <ArrowDown aria-hidden="true" size={14} strokeWidth={2} />
      Jump to latest
    </Button>
  );
}
