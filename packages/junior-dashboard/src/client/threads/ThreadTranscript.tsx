import {
  createContext,
  memo,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { History } from "lucide-react";
import type { ShowTranscriptRow } from "./transcriptBottomPinning";
import { cn } from "../styles";
import type { ThreadMailboxMessage } from "./threadOutbox";

import { EmptyTelemetry } from "../components/EmptyTelemetry";
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Card } from "../components/layout/Card";
import { unavailableTranscriptLabel } from "../format";
import { DisplayText, KnownObjectsProvider } from "../display-text/DisplayText";
import { transcriptMessagesFromEvents } from "./eventTranscript";
import type {
  ThreadTranscript,
  TranscriptViewMessage,
  TranscriptViewSubagentPart,
} from "../types";
import { LeadWork, leadChatEntries } from "./LeadWork";
import { TranscriptTasksLine } from "./TranscriptTasksLine";
import { TranscriptThreadStartView } from "./TranscriptThreadStartView";
import { TranscriptContextEventView } from "./TranscriptContextEventView";
import { TranscriptActivityGroup } from "./TranscriptActivityGroup";
import { TranscriptToolView } from "./TranscriptToolView";
import { TranscriptReceivedAgentMessage } from "./TranscriptAgentMessage";
import { isReceivedAgentMessage } from "./agentMessage";
import { TranscriptReasoningView } from "./TranscriptReasoningView";
import { TranscriptAttachmentsDeliveredView } from "./TranscriptAttachmentsDeliveredView";
import { TranscriptStructuredEventView } from "./TranscriptStructuredEventView";
import { TranscriptFailureView } from "./TranscriptFailureView";
import {
  structuredEventIcon,
  TranscriptRailEvent,
} from "./TranscriptRailEvent";
import {
  TranscriptReplyRatings,
  useTranscriptReplyRatings,
} from "./ReplyRatingActions";
import { TranscriptMessageContextView } from "./TranscriptMessageContextView";
import {
  RedactedMessageView,
  TranscriptMessageView,
} from "./TranscriptMessageView";
import { TranscriptEventView } from "./TranscriptEventView";
import {
  createVisibleRowsStore,
  TranscriptAnswerLinks,
  TranscriptAnswerLinkSegments,
  transcriptAnswerLinks,
  transcriptAnswerLinksValue,
} from "./TranscriptAnswerLinks";
import {
  isAutomationTriggerMessage,
  TranscriptAutomationTriggerView,
} from "./TranscriptAutomationTriggerView";
import { TranscriptTypingIndicator } from "./TranscriptTypingIndicator";
import { groupTranscriptMessages } from "./transcriptRenderModel";
import { transcriptRowAnchor } from "./threadRoutes";
import { useTranscriptSearch } from "./transcriptSearch";
import {
  TranscriptOpenRows,
  TranscriptRow,
  TranscriptRows,
  TranscriptUnreadMarker,
} from "./TranscriptRows";
import {
  askRowIndex,
  defaultTranscriptRowSize,
  liveActivityIndex,
  rowIndexBeforeSeq,
  rowIndexForSeq,
  transcriptListRows,
  transcriptRowSizeClass,
  UNREAD_MARKER_KEY,
  type TranscriptListRow,
  transcriptDayLabels,
} from "./transcriptListRows";
import { useVirtualRows } from "./virtualRows";
import { TranscriptImagesProvider } from "./TranscriptAttachment";
import { TranscriptTimestampProvider } from "./TranscriptTimestamp";
import type { TranscriptUnreadRange } from "./transcriptReadPosition";
import { ComfortableDensityContext } from "./threadDensity";
import { formatTime, getDashboardTimeZone } from "../time";
import { isSpaceRoot } from "../spaces/spaceRoot";

type TranscriptEntry = ReturnType<typeof groupTranscriptMessages>[number];
type TranscriptContextEntry = Extract<TranscriptEntry, { kind: "context" }>;
type TranscriptFailureEntry = Extract<TranscriptEntry, { kind: "failure" }>;
type TranscriptMessageEntry = Extract<TranscriptEntry, { kind: "message" }>;
type TranscriptAttachmentsDeliveredEntry = Extract<
  TranscriptEntry,
  { kind: "attachments_delivered" }
>;
type TranscriptStructuredEventEntry = Extract<
  TranscriptEntry,
  { kind: "structured_event" }
>;
type TranscriptReasoningEntry = Extract<TranscriptEntry, { kind: "reasoning" }>;
type TranscriptSubagentEntry = Extract<TranscriptEntry, { kind: "subagent" }>;
type TranscriptToolEntry = Extract<TranscriptEntry, { kind: "tool" }>;

const ASK_HIGHLIGHT_MS = 1_600;

export type TranscriptAskReveal = {
  itemId: string;
  version: number;
};

export const TranscriptAskRevealContext = createContext<
  | (TranscriptAskReveal & {
      showRow(row: Element): boolean;
    })
  | undefined
>(undefined);

export const TranscriptShowRowContext = createContext<
  ShowTranscriptRow | undefined
>(undefined);

function renderReasoningEntry(entry: TranscriptReasoningEntry): ReactNode {
  return (
    <TranscriptReasoningView
      openKey={entry.key}
      part={entry.part}
      timestamp={entry.timestamp}
    />
  );
}

function renderThreadEntry(entry: TranscriptSubagentEntry): ReactNode {
  return (
    <TranscriptRailEvent kind="thread">
      <TranscriptThreadStartView
        openKey={entry.key}
        part={entry.part}
        replyCard={entry.replyCard}
        timestamp={entry.timestamp}
      />
    </TranscriptRailEvent>
  );
}

function renderTaskEntries(
  entries: TranscriptSubagentEntry[],
  onOpenTranscript: (part: TranscriptViewSubagentPart) => void,
): ReactNode {
  return (
    <TranscriptTasksLine
      entries={entries}
      onOpenTranscript={onOpenTranscript}
    />
  );
}

export const ThreadTranscriptView = memo(
  function ConversationTranscriptView(props: {
    onOpenSubagentTranscript?:
      | ((args: {
          part: TranscriptViewSubagentPart;
          conversation: ThreadTranscript;
        }) => void)
      | undefined;
    conversation: ThreadTranscript;
    pendingMessages?: readonly ThreadMailboxMessage[] | undefined;
    responding?: boolean;
    revealSeq?: number | undefined;
    scrollAnchorKey?: () => string | undefined;
    unread?: TranscriptUnreadRange | undefined;
  }) {
    const { events, annotations } = props.conversation;
    const messages = useMemo(
      () =>
        transcriptMessagesFromEvents(
          events,
          annotations,
          props.pendingMessages,
        ),
      [events, annotations, props.pendingMessages],
    );

    return (
      <TranscriptTimestampProvider>
        <TranscriptImagesProvider
          threadId={props.conversation.threadId}
          messages={messages}
        >
          <KnownObjectsProvider annotations={annotations}>
            <section className="min-w-0 pt-1">
              <SegmentEvents
                onOpenSubagentTranscript={props.onOpenSubagentTranscript}
                conversation={props.conversation}
                messages={messages}
                responding={props.responding && !props.conversation.lead}
                revealSeq={props.revealSeq}
                scrollAnchorKey={props.scrollAnchorKey}
                unread={props.unread}
              />
              {props.conversation.lead ? (
                <LeadWork
                  messages={messages}
                  lead={props.conversation.lead}
                  open={(part) =>
                    props.onOpenSubagentTranscript?.({
                      part,
                      conversation: props.conversation,
                    })
                  }
                />
              ) : null}
            </section>
          </KnownObjectsProvider>
        </TranscriptImagesProvider>
      </TranscriptTimestampProvider>
    );
  },
);

function SegmentEvents(
  props: TranscriptListPlacement & {
    onOpenSubagentTranscript?:
      | ((args: {
          part: TranscriptViewSubagentPart;
          conversation: ThreadTranscript;
        }) => void)
      | undefined;
    conversation: ThreadTranscript;
    messages: TranscriptViewMessage[];
    responding?: boolean | undefined;
    unread?: TranscriptUnreadRange | undefined;
  },
) {
  const placement = {
    revealSeq: props.revealSeq,
    scrollAnchorKey: props.scrollAnchorKey,
  };
  return (
    <TranscriptRows>
      {props.conversation.eventHistory.status === "expired" ? (
        <>
          <ExpiredTranscriptView
            conversation={props.conversation}
            expiredAt={props.conversation.eventHistory.expiredAt}
          />
          {props.responding ? <TranscriptThinkingRow /> : null}
        </>
      ) : props.conversation.eventHistory.status === "available" ? (
        <VisibleTranscriptEntries
          {...placement}
          onOpenSubagentTranscript={props.onOpenSubagentTranscript}
          responding={props.responding}
          transcript={props.messages}
          conversation={props.conversation}
          unread={props.unread}
        />
      ) : props.conversation.eventHistory.status === "redacted" &&
        props.messages.length > 0 ? (
        <RedactedTranscriptView
          {...placement}
          onOpenSubagentTranscript={props.onOpenSubagentTranscript}
          conversation={props.conversation}
          messages={props.messages}
          responding={props.responding}
        />
      ) : props.messages.length > 0 ? (
        <VisibleTranscriptEntries
          {...placement}
          onOpenSubagentTranscript={props.onOpenSubagentTranscript}
          responding={props.responding}
          transcript={props.messages}
          conversation={props.conversation}
        />
      ) : (
        <>
          <EmptyTelemetry>
            {unavailableTranscriptLabel(props.conversation)}
          </EmptyTelemetry>
          {props.responding ? <TranscriptThinkingRow /> : null}
        </>
      )}
    </TranscriptRows>
  );
}

function TranscriptThinkingRow() {
  return (
    <TranscriptRow indent>
      <TranscriptTypingIndicator />
    </TranscriptRow>
  );
}

function ExpiredTranscriptView(props: {
  conversation: ThreadTranscript;
  expiredAt: string;
}) {
  const { summary, summaryMentions } = props.conversation;
  return (
    <>
      {summary ? (
        <Card as="section" padding="md" variant="section">
          <h3 className="mt-0 mb-3 font-display text-lg font-medium text-dashboard-text">
            Summary
          </h3>
          <DisplayText mentions={summaryMentions} text={summary} />
        </Card>
      ) : null}
      <Empty className="flex items-start gap-3 border-dashed border-dashboard-border-emphasis bg-dashboard-fill-soft">
        <EmptyMedia>
          <History />
        </EmptyMedia>
        <div className="min-w-0">
          <EmptyTitle>Transcript expired</EmptyTitle>
          <EmptyDescription className="mt-1 text-sm">
            The retention policy removed these events on{" "}
            <time dateTime={props.expiredAt}>
              {formatTime(props.expiredAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
            .{summary ? " The summary above is still available." : null}
          </EmptyDescription>
        </div>
      </Empty>
    </>
  );
}

const VisibleTranscriptEntries = memo(function VisibleTranscriptEntries(
  props: TranscriptListPlacement & {
    onOpenSubagentTranscript?:
      | ((args: {
          part: TranscriptViewSubagentPart;
          conversation: ThreadTranscript;
        }) => void)
      | undefined;
    responding?: boolean | undefined;
    transcript: TranscriptViewMessage[];
    conversation: ThreadTranscript;
    unread?: TranscriptUnreadRange | undefined;
  },
) {
  const lead = Boolean(props.conversation.lead);
  const entries = useMemo(() => {
    const all = groupTranscriptMessages(props.transcript);
    return lead ? leadChatEntries(all) : all;
  }, [props.transcript, lead]);
  return (
    <TranscriptEntryList
      dayLabels={isSpaceRoot(props.conversation)}
      entries={entries}
      key={props.conversation.threadId}
      keyPrefix={props.conversation.threadId}
      responding={props.responding}
      revealSeq={props.revealSeq}
      scrollAnchorKey={props.scrollAnchorKey}
      unread={props.unread}
      renderContext={(entry) => (
        <TranscriptRailEvent kind="compaction">
          <TranscriptContextEventView
            part={entry.part}
            timestamp={entry.timestamp}
          />
        </TranscriptRailEvent>
      )}
      renderFailure={(entry) => (
        <TranscriptFailureView
          eventId={entry.eventId}
          failureCode={entry.failureCode}
          failureReason={entry.failureReason}
          sentryEventUrl={entry.sentryEventUrl}
          timestamp={entry.timestamp}
        />
      )}
      renderMessage={(entry, footer) =>
        props.conversation.sourceTask &&
        isAutomationTriggerMessage(props.conversation, entry.message) ? (
          <TranscriptAutomationTriggerView
            message={entry.message}
            sourceTask={props.conversation.sourceTask}
          />
        ) : isReceivedAgentMessage(entry.message) ? (
          <TranscriptReceivedAgentMessage
            conversation={props.conversation}
            message={entry.message}
          />
        ) : entry.message.eventType ? (
          <TranscriptRailEvent
            kind="event"
            objectType={entry.message.eventObjectType}
          >
            <TranscriptEventView
              threadId={props.conversation.threadId}
              message={entry.message}
              openKey={entry.key}
            />
          </TranscriptRailEvent>
        ) : entry.message.context ? (
          <TranscriptRailEvent kind="message_context">
            <TranscriptMessageContextView
              message={entry.message}
              conversation={props.conversation}
            />
          </TranscriptRailEvent>
        ) : (
          <TranscriptMessageView
            footer={footer}
            message={entry.message}
            conversation={props.conversation}
          />
        )
      }
      renderAttachmentsDelivered={(entry) => (
        <TranscriptAttachmentsDeliveredView
          conversation={props.conversation}
          part={entry.part}
          timestamp={entry.timestamp}
        />
      )}
      renderStructuredEvent={(entry) => (
        <TranscriptRailEvent
          icon={structuredEventIcon(entry.part.presentation.icon)}
          kind="structured_event"
        >
          <TranscriptStructuredEventView
            part={entry.part}
            timestamp={entry.timestamp}
          />
        </TranscriptRailEvent>
      )}
      renderThread={renderThreadEntry}
      renderTasks={(entries) =>
        renderTaskEntries(entries, (part) =>
          props.onOpenSubagentTranscript?.({
            part,
            conversation: props.conversation,
          }),
        )
      }
      renderReasoning={renderReasoningEntry}
      renderTool={(entry) => (
        <TranscriptToolView
          conversation={props.conversation}
          part={entry.part}
          timestamp={entry.timestamp}
        />
      )}
    />
  );
});

type TranscriptEntryRenderers = {
  renderAttachmentsDelivered: (
    entry: TranscriptAttachmentsDeliveredEntry,
  ) => ReactNode;
  renderContext: (entry: TranscriptContextEntry) => ReactNode;
  renderFailure: (entry: TranscriptFailureEntry) => ReactNode;
  renderMessage: (
    entry: TranscriptMessageEntry,
    footer?: ReactNode,
  ) => ReactNode;
  renderStructuredEvent: (entry: TranscriptStructuredEventEntry) => ReactNode;
  renderReasoning: (entry: TranscriptReasoningEntry) => ReactNode;
  renderThread: (entry: TranscriptSubagentEntry) => ReactNode;
  renderTasks: (entries: TranscriptSubagentEntry[]) => ReactNode;
  renderTool: (entry: TranscriptToolEntry) => ReactNode;
};

function TranscriptEntryList(
  props: TranscriptEntryRenderers &
    TranscriptListPlacement & {
      entries: TranscriptEntry[];
      dayLabels?: boolean | undefined;
      keyPrefix: string;
      responding?: boolean | undefined;
      unread?: TranscriptUnreadRange | undefined;
    },
) {
  const search = useTranscriptSearch();
  const comfortable = use(ComfortableDensityContext);
  const activityKeys = useRef(new Map<string, string>());
  const [openRows] = useState(() => new Map<string, boolean>());
  const replyRatings = useTranscriptReplyRatings();
  const listRef = useRef<HTMLDivElement>(null);
  const searchQuery = search.active ? search.normalizedQuery : undefined;
  const rows = useMemo(
    () =>
      transcriptListRows({
        entries: props.entries,
        keyPrefix: props.keyPrefix,
        knownActivityKeys: activityKeys.current,
        search: searchQuery,
        unread: props.unread,
      }),
    [props.entries, props.keyPrefix, props.unread, searchQuery],
  );
  const indexByKey = useMemo(
    () => new Map(rows.map((row, index) => [row.key, index])),
    [rows],
  );
  const days = useMemo(
    () =>
      props.dayLabels && searchQuery === undefined
        ? transcriptDayLabels(rows, Date.now(), getDashboardTimeZone())
        : undefined,
    [props.dayLabels, rows, searchQuery],
  );
  const matchCount = searchQuery === undefined ? 0 : rows.length;
  const { match, onMatches } = search;
  const showRow = use(TranscriptShowRowContext);
  const shownMatch = useRef<{
    firstKey?: string;
    matchKey?: string;
    query?: string;
  }>({});
  useEffect(() => {
    const previous = shownMatch.current;
    const sameQuery = previous.query === searchQuery;
    const prepended =
      matchCount > 0 && sameQuery && previous.firstKey !== undefined
        ? (indexByKey.get(previous.firstKey) ?? 0)
        : 0;
    const current = Math.min(match + prepended, matchCount - 1);
    const matchKey = matchCount > 0 ? rows[current]?.key : undefined;
    shownMatch.current = {
      firstKey: rows[0]?.key,
      matchKey,
      query: searchQuery,
    };
    onMatches?.(matchCount, prepended);
    if (
      !sameQuery ||
      matchKey === undefined ||
      matchKey === previous.matchKey
    ) {
      return;
    }
    const row = listRef.current?.querySelector(`[data-index="${current}"]`);
    if (row) showRow?.(row, { instant: true });
  }, [indexByKey, match, matchCount, onMatches, rows, searchQuery, showRow]);
  const askReveal = use(TranscriptAskRevealContext);
  const askItemId = askReveal?.itemId;
  const askIndex = useMemo(
    () => (askItemId === undefined ? undefined : askRowIndex(rows, askItemId)),
    [askItemId, rows],
  );
  const shownAskVersion = useRef<number>(undefined);
  const askHighlight = useRef<{ record: Element; timer: number }>(undefined);
  useEffect(() => {
    const list = listRef.current;
    if (
      !list ||
      !askReveal ||
      askIndex === undefined ||
      shownAskVersion.current === askReveal.version
    ) {
      return;
    }
    const show = () => {
      const row = list.querySelector(`[data-index="${askIndex}"]`);
      const record = row?.querySelector("[data-inbox-item-ask]");
      if (!row || !record) return false;
      shownAskVersion.current = askReveal.version;
      if (!askReveal.showRow(row)) return true;
      const previous = askHighlight.current;
      if (previous) {
        window.clearTimeout(previous.timer);
        previous.record.removeAttribute("data-highlighted");
      }
      record.setAttribute("data-highlighted", "");
      askHighlight.current = {
        record,
        timer: window.setTimeout(() => {
          record.removeAttribute("data-highlighted");
          askHighlight.current = undefined;
        }, ASK_HIGHLIGHT_MS),
      };
      return true;
    };
    if (show()) return;
    const observer = new MutationObserver(() => {
      if (show()) observer.disconnect();
    });
    observer.observe(list, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [askIndex, askReveal]);
  useEffect(() => () => window.clearTimeout(askHighlight.current?.timer), []);
  const [visibleRows] = useState(createVisibleRowsStore);
  const answerLinks = useMemo(
    () => transcriptAnswerLinksValue(transcriptAnswerLinks(rows), visibleRows),
    [rows, visibleRows],
  );
  const anchorKey = props.scrollAnchorKey?.();
  const markerIndex = indexByKey.get(UNREAD_MARKER_KEY);
  const revealIndex =
    props.revealSeq === undefined
      ? undefined
      : rowIndexForSeq(rows, props.revealSeq);
  const virtualizer = useVirtualRows({
    count: rows.length,
    defaultSize: (sizeClass) =>
      defaultTranscriptRowSize(sizeClass, comfortable),
    gap: comfortable ? 12 : 4,
    getItemKey: (index) => rows[index]!.key,
    keptIndexes: [
      anchorKey === undefined ? undefined : indexByKey.get(anchorKey),
      markerIndex,
      markerIndex === undefined ? undefined : markerIndex + 1,
      revealIndex,
      revealIndex === undefined ? undefined : revealIndex - 1,
      props.revealSeq === undefined
        ? undefined
        : rowIndexBeforeSeq(rows, props.revealSeq),
      matchCount === 0 ? undefined : match,
      askIndex,
    ],
    listRef,
    sizeClass: (index) => transcriptRowSizeClass(rows[index]!),
  });
  useLayoutEffect(() => visibleRows.set(virtualizer.range));
  const {
    renderAttachmentsDelivered,
    renderContext,
    renderFailure,
    renderMessage,
    renderReasoning,
    renderStructuredEvent,
    renderThread,
    renderTasks,
    renderTool,
  } = props;
  const renderEntry = useCallback(
    (entry: TranscriptEntry, tasks?: TranscriptSubagentEntry[]): ReactNode => {
      if (entry.kind === "subagent") return renderThread(entry);
      if (entry.kind === "context") return renderContext(entry);
      if (entry.kind === "attachments_delivered") {
        return renderAttachmentsDelivered(entry);
      }
      if (entry.kind === "structured_event") {
        return renderStructuredEvent(entry);
      }
      if (entry.kind === "failure") return renderFailure(entry);
      if (entry.kind === "reasoning") return renderReasoning(entry);
      if (entry.kind === "tool") return renderTool(entry);
      return renderMessage(entry, tasks ? renderTasks(tasks) : undefined);
    },
    [
      renderAttachmentsDelivered,
      renderContext,
      renderFailure,
      renderMessage,
      renderReasoning,
      renderStructuredEvent,
      renderTasks,
      renderThread,
      renderTool,
    ],
  );

  const liveIndex =
    props.responding && !search.active ? liveActivityIndex(rows) : undefined;
  const thinking =
    props.responding && liveIndex === undefined ? (
      <TranscriptThinkingRow />
    ) : null;

  if (search.active && rows.length === 0) {
    return (
      <>
        <EmptyTelemetry>No events match your search.</EmptyTelemetry>
        {thinking}
      </>
    );
  }

  return (
    <TranscriptAnswerLinks value={answerLinks}>
      <TranscriptOpenRows value={openRows}>
        <TranscriptReplyRatings value={replyRatings}>
          <div
            className="relative min-w-0"
            ref={listRef}
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((item) => (
              <VirtualTranscriptRow
                current={matchCount > 0 && item.index === match}
                day={days?.get(item.index)}
                index={item.index}
                key={item.key}
                live={item.index === liveIndex}
                measure={virtualizer.measureElement}
                offset={item.start - virtualizer.options.scrollMargin}
                renderEntry={renderEntry}
                renderTasks={renderTasks}
                row={rows[item.index]!}
                rowAnchor={rowAnchorAt(rows, item.index)}
              />
            ))}
          </div>
        </TranscriptReplyRatings>
      </TranscriptOpenRows>
      {thinking}
    </TranscriptAnswerLinks>
  );
}

type TranscriptListPlacement = {
  revealSeq?: number | undefined;
  scrollAnchorKey?: (() => string | undefined) | undefined;
};

const VirtualTranscriptRow = memo(function VirtualTranscriptRow(props: {
  current: boolean;
  day?: string | undefined;
  index: number;
  live: boolean;
  measure: (element: HTMLElement | null) => void;
  offset: number;
  renderEntry: (
    entry: TranscriptEntry,
    tasks?: TranscriptSubagentEntry[],
  ) => ReactNode;
  renderTasks: TranscriptEntryRenderers["renderTasks"];
  row: TranscriptListRow;
  rowAnchor: string | undefined;
}) {
  const { row } = props;
  return (
    <div
      className={cn(
        "absolute left-0 top-0 w-full rounded-lg",
        props.current && "ring-1 ring-amber-400/40",
      )}
      data-index={props.index}
      ref={props.measure}
      style={{ transform: `translateY(${props.offset}px)` }}
    >
      <TranscriptAnswerLinkSegments index={props.index} />
      {props.day ? <TranscriptDaySeparator label={props.day} /> : null}
      {row.kind === "unread_marker" ? (
        <TranscriptUnreadMarker />
      ) : row.kind === "activity" ? (
        <TranscriptRow
          anchorKey={row.key}
          id={props.rowAnchor}
          indent
          seq={row.seq}
        >
          <TranscriptActivityGroup
            entries={row.entries}
            live={props.live}
            openKey={row.key}
            renderEntry={props.renderEntry}
          />
        </TranscriptRow>
      ) : row.kind === "tasks" ? (
        <TranscriptRow
          anchorKey={row.key}
          id={props.rowAnchor}
          indent
          seq={row.seq}
        >
          {props.renderTasks(row.entries)}
        </TranscriptRow>
      ) : (
        <TranscriptRow anchorKey={row.key} id={props.rowAnchor} seq={row.seq}>
          {props.renderEntry(row.entry, row.tasks)}
        </TranscriptRow>
      )}
    </div>
  );
});

function rowAnchorAt(
  rows: readonly TranscriptListRow[],
  index: number,
): string | undefined {
  const seq = rowSeq(rows[index]);
  return seq === undefined || seq === rowSeq(rows[index - 1])
    ? undefined
    : transcriptRowAnchor(seq);
}

function rowSeq(row: TranscriptListRow | undefined): number | undefined {
  return row && row.kind !== "unread_marker" ? row.seq : undefined;
}

function RedactedTranscriptView(
  props: TranscriptListPlacement & {
    onOpenSubagentTranscript?:
      | ((args: {
          part: TranscriptViewSubagentPart;
          conversation: ThreadTranscript;
        }) => void)
      | undefined;
    conversation: ThreadTranscript;
    messages: TranscriptViewMessage[];
    responding?: boolean | undefined;
  },
) {
  return (
    <TranscriptEntryList
      entries={groupTranscriptMessages(props.messages)}
      key={props.conversation.threadId}
      keyPrefix={`${props.conversation.threadId}:redacted`}
      responding={props.responding}
      revealSeq={props.revealSeq}
      scrollAnchorKey={props.scrollAnchorKey}
      renderContext={(entry) => (
        <TranscriptRailEvent kind="compaction">
          <TranscriptContextEventView
            part={entry.part}
            timestamp={entry.timestamp}
          />
        </TranscriptRailEvent>
      )}
      renderFailure={(entry) => (
        <TranscriptFailureView
          eventId={entry.eventId}
          failureCode={entry.failureCode}
          failureReason={entry.failureReason}
          sentryEventUrl={entry.sentryEventUrl}
          timestamp={entry.timestamp}
        />
      )}
      renderMessage={(entry, footer) =>
        props.conversation.sourceTask &&
        isAutomationTriggerMessage(props.conversation, entry.message) ? (
          <TranscriptAutomationTriggerView
            message={entry.message}
            sourceTask={props.conversation.sourceTask}
          />
        ) : entry.message.eventType ? (
          <TranscriptRailEvent
            kind="event"
            objectType={entry.message.eventObjectType}
          >
            <TranscriptEventView
              threadId={props.conversation.threadId}
              message={entry.message}
              openKey={entry.key}
            />
          </TranscriptRailEvent>
        ) : entry.message.context ? (
          <TranscriptRailEvent kind="message_context">
            <TranscriptMessageContextView
              message={entry.message}
              conversation={props.conversation}
              redacted
            />
          </TranscriptRailEvent>
        ) : (
          <RedactedMessageView
            footer={footer}
            message={entry.message}
            conversation={props.conversation}
          />
        )
      }
      renderAttachmentsDelivered={(entry) => (
        <TranscriptAttachmentsDeliveredView
          conversation={props.conversation}
          part={entry.part}
          timestamp={entry.timestamp}
        />
      )}
      renderStructuredEvent={(entry) => (
        <TranscriptRailEvent
          icon={structuredEventIcon(entry.part.presentation.icon)}
          kind="structured_event"
        >
          <TranscriptStructuredEventView
            part={entry.part}
            timestamp={entry.timestamp}
          />
        </TranscriptRailEvent>
      )}
      renderThread={renderThreadEntry}
      renderTasks={(entries) =>
        renderTaskEntries(entries, (part) =>
          props.onOpenSubagentTranscript?.({
            part,
            conversation: props.conversation,
          }),
        )
      }
      renderReasoning={renderReasoningEntry}
      renderTool={(entry) => (
        <TranscriptToolView
          conversation={props.conversation}
          part={entry.part}
          timestamp={entry.timestamp}
        />
      )}
    />
  );
}

function TranscriptDaySeparator(props: { label: string }) {
  return (
    <div
      aria-label={props.label}
      className="flex items-center gap-3 pb-2 pt-4 font-sans text-xs font-medium text-dashboard-text-faint"
      role="separator"
    >
      <span className="h-px flex-1 bg-dashboard-border-subtle" />
      {props.label}
      <span className="h-px flex-1 bg-dashboard-border-subtle" />
    </div>
  );
}
