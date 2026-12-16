import { threadTurnIsActive } from "../../threads/turnActivity";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import {
  type ThreadFeed,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";

import type { ThreadData } from "../../threads/queries";
import { ThreadSidePanelLayout } from "../../threads/ThreadSidePanelLayout";
import {
  applyPendingArchiveUpdate,
  useArchiveThread,
  type ArchivedFromThreadState,
  type PendingArchiveThreadUpdate,
} from "../../threads/threadArchive";
import { usePinThread } from "../../threads/usePinThread";
import { useJoinOrLeaveThread } from "../../threads/useJoinOrLeaveThread";
import { useLeaveThread } from "../../threads/useLeaveThread";
import { LeaveThreadDialog } from "../../threads/LeaveThreadDialog";
import { useThreadDelivery } from "../../threads/useThreadDelivery";
import { useRenameThread } from "../../threads/useRenameThread";
import { threadShowsThinking } from "../../threads/transcript";
import { useAnswerAwaitsTurn } from "../../inbox/viewerItemActions";
import {
  ThreadCatchUpContext,
  useThreadCatchUp,
} from "../../threads/threadCatchUpState";
import { buildThreadMarkdown } from "../../markdownExport";
import {
  THREAD_ASK_PARAM,
  THREAD_PREVIEW_EDIT_PARAM,
  THREAD_PREVIEW_PARAM,
  THREAD_EVENT_PARAM,
  THREAD_MESSAGE_PARAM,
  THREAD_TURN_PARAM,
  parseThreadEventSeq,
  parseTranscriptRowHash,
  readOpenEventLog,
  readReplyFocus,
  turnStartedEventSeq,
} from "../../threads/threadRoutes";
import { ThreadHeader } from "./ThreadHeader";
import { eventDetailsTrigger, turnContextTrigger } from "./panelTriggers";
import { ContinueInSlackDialog } from "../../threads/ContinueInSlackDialog";
import { MoveToSpaceDialog } from "../../spaces/MoveToSpaceDialog";
import { isSpaceRoot, spaceRootMenuState } from "../../spaces/spaceRoot";
import { useSpaceActions } from "../../spaces/SpaceActions";
import { useSpaceData } from "../../spaces/queries";
import { SpaceChip } from "../../spaces/SpaceChip";
import { ThreadIcon } from "../../threads/ThreadIcon";
import { threadIconId } from "../../threads/threadIconMark";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { ThreadDock } from "./ThreadDock";
import { useThreadDetailsOpen } from "./useThreadDetailsOpen";
import { useZenMode } from "../../components/layout/PaneNav";
import { useReportEventLogShown } from "../../components/paletteEventLog";
import { showMemoryRow, useThreadMemories } from "../../threads/threadMemory";
import { ThreadEventDetails } from "../../threads/ThreadEventDetails";
import { ThreadEventLogLoading } from "../../threads/ThreadEventLog";
import { adjacentEventLogSeqs, eventLogRows } from "../../threads/eventLog";
import {
  TranscriptSearchProvider,
  useTranscriptSearchMatch,
} from "../../threads/transcriptSearch";
import {
  TurnContextDetails,
  type TurnContextPanel,
  type TurnContextSelection,
} from "../../threads/TranscriptTurnContextView";
import { DashboardApiError } from "../../http";
import { ThreadForkLinks } from "../../threads/ThreadForkLinks";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../../threads/StatusIndicator";
import { useInboxItemData } from "../../inbox/queries";
import type { WaitingQuestion } from "../../inbox/WaitingQuestions";
import {
  itemThreadId,
  inboxItemIdFromToolCall,
} from "../../inbox/inboxItemFormat";
import { threadLinks } from "../../threads/ThreadLinkedWork";
import { ThreadPrivacyChip } from "../../threads/ThreadMeta";
import {
  buildThreads,
  threadDetailTitle,
  threadDisplayTitle,
  threadFromDetail,
} from "../../format";
import { useDocumentTitle } from "../../documentTitle";
import { Card } from "../../components/layout/Card";
import { useRegisterMobileHeaderBack } from "../../components/layout/DashboardChrome";
import { ArchiveChildDialog } from "../../threads/ArchiveChildDialog";
import {
  ChatLayout,
  TranscriptColumn,
  transcriptScrollClassName,
} from "../../threads/ChatLayout";
import type { ThreadComposerHandle } from "../../threads/ThreadComposer";
import { ThreadOutline, useThreadOutline } from "../../threads/ThreadOutline";
import { useThreadQuestions } from "../../threads/threadQuestions";
import {
  QuickQuestionPanel,
  QuickQuestionSelectionButton,
  useQuickQuestionThread,
} from "../../threads/QuickQuestion";
import { Transcript } from "../../threads/TranscriptView";
import type { ShowTranscriptRow } from "../../threads/transcriptBottomPinning";
import type { TranscriptAskReveal } from "../../threads/ThreadTranscript";
import {
  readThreadStartPosition,
  useMarkThreadRead,
  useReadPositionAtOpen,
} from "../../threads/transcriptReadPosition";
import { TranscriptLoading } from "../../threads/TranscriptLoading";
import { recordContentShown } from "../../sentry";
import {
  readThreadLink,
  unheldLinkStart,
  useHistoryAround,
  type ThreadLink,
  type TranscriptHistory,
} from "../../threads/transcriptAroundHistory";
import type { TranscriptViewMode } from "../../threads/transcriptRenderModel";
import {
  ArtifactPreviewPanel,
  OpenArtifactPreviewContext,
} from "../../threads/ArtifactPreviewPanel";
import { ArtifactCommentsContext } from "../../threads/artifactComments";
import { useArtifactPreview } from "../../threads/useArtifactPreview";
import { useSubagentDrawer } from "./useSubagentDrawer";

export { liveModelId } from "../../threads/ThreadMeta";

export function ThreadPage(props: {
  threadId: string;
  data?: { conversations: ThreadFeed } | undefined;
  detail: ThreadData;
  listPath?: string | undefined;
  pendingArchiveUpdate?: PendingArchiveThreadUpdate | undefined;
  sidebarToggle?: ReactNode;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const showRowRef = useRef<ShowTranscriptRow>(null);
  const replyRef =
    useRef<Pick<ThreadComposerHandle, "appendText" | "focus">>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusDetailsOnOpen = useRef(false);
  const subagent = useSubagentDrawer();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedEventSeq = parseThreadEventSeq(
    searchParams.get(THREAD_EVENT_PARAM),
  );
  const linkedTurnId = searchParams.get(THREAD_TURN_PARAM) ?? undefined;
  const linkedMessageId = searchParams.get(THREAD_MESSAGE_PARAM) ?? undefined;
  const eventOpen =
    selectedEventSeq !== undefined || linkedTurnId !== undefined;
  const { closeDetails, closedByReader, detailsOpen, openDetails, reviewOpen } =
    useThreadDetailsOpen(eventOpen);
  const [turnContext, setTurnContext] = useState<TurnContextSelection>();
  const [preview, setPreview, artifactComments, editing, setEditing] =
    useArtifactPreview(props.threadId, props.detail.data);
  const [memoryJumpSeq, setMemoryJumpSeq] = useState<number>();
  const [revealSeq, setRevealSeq] = useState<number>();
  const [askReveal, setAskReveal] = useState<
    TranscriptAskReveal & { turnId?: string | undefined }
  >();
  const [revealConversationId, setRevealConversationId] = useState(
    props.threadId,
  );
  if (revealConversationId !== props.threadId) {
    setRevealConversationId(props.threadId);
    setMemoryJumpSeq(undefined);
    setRevealSeq(undefined);
    setAskReveal(undefined);
  }
  const quickQuestion = useQuickQuestionThread(props.threadId);
  const showQuickQuestion =
    Boolean(quickQuestion.thread) && !eventOpen && !turnContext;
  const spaceRoot = isSpaceRoot(props.detail.data);
  const spaceId = props.detail.data?.space?.id;
  const rootSpace = useSpaceData(spaceRoot ? spaceId : undefined).data;
  const spaceActions = useSpaceActions(rootSpace);
  const showDetails =
    detailsOpen &&
    !eventOpen &&
    !turnContext &&
    !quickQuestion.thread &&
    !preview;
  const zen = useZenMode();
  const detailsShown = showDetails && !zen.active;
  useLayoutEffect(() => {
    if (!showDetails || !focusDetailsOnOpen.current) return;
    focusDetailsOnOpen.current = false;
    pageRef.current
      ?.querySelector<HTMLButtonElement>('[data-slot="details-panel-close"]')
      ?.focus({ preventScroll: true });
  }, [showDetails]);
  const location = useLocation();
  const linkedRowSeq = parseTranscriptRowHash(location.hash);
  const eventLogRequested = readOpenEventLog(location.state);
  const [viewState, setView] = useState<TranscriptViewMode>(() =>
    eventOpen || eventLogRequested ? "raw" : "rich",
  );
  const [eventLogLocationKey, setEventLogLocationKey] = useState(location.key);
  if (eventLogRequested && eventLogLocationKey !== location.key) {
    setEventLogLocationKey(location.key);
    setView("raw");
  }
  const view = eventOpen ? "raw" : viewState;
  useReportEventLogShown(view === "raw");
  const [search, setSearch] = useState("");
  const searchMatch = useTranscriptSearchMatch(search);
  const [continueInSlackOpen, setContinueInSlackOpen] = useState(false);
  const [movingToSpace, setMovingToSpace] = useState(false);
  const [pinRequestVersion, setPinRequestVersion] = useState(0);
  const threadId = props.threadId;
  const summaries = props.data?.conversations.threads ?? [];
  const conversations = buildThreads(summaries);
  const [startAtUnread] = useState(
    () => readThreadStartPosition() === "unread",
  );
  const [startAtLink, setStartAtLink] = useState(
    () => readThreadLink(searchParams, location.hash) !== undefined,
  );
  const detail = props.detail;
  const answerAwaitsTurn = useAnswerAwaitsTurn(threadId, detail.snapshot);
  const [showLatest, setShowLatest] = useState(false);
  const opensAtUnread = startAtUnread && !showLatest && !startAtLink;
  const [linkStart, setLinkStart] = useState(() => {
    const link = readThreadLink(searchParams, location.hash);
    return link && unheldLinkStart(detail.data?.events, link);
  });
  const showLatestPage = useCallback(() => {
    setShowLatest(true);
    setLinkStart(undefined);
  }, []);
  const memoryList = useThreadMemories(threadId).data;
  // A Lead's cards share this read with the rest of the page's details.
  useThreadQuestions(
    threadId,
    view === "rich" && detail.data?.lead ? detail.data.events : undefined,
  );
  // The outline needs only the id, so it starts with the page's other
  // reads, not after the transcript's first render, which can be slower.
  useThreadOutline(
    threadId,
    view === "rich" &&
      (detail.data?.eventHistory.status ?? "available") === "available",
  );
  const archive = useArchiveThread(threadId);
  const [confirmChildArchive, setConfirmChildArchive] = useState(false);
  const navigate = useNavigate();
  const setArchived = (archived: boolean) => {
    archive.mutate({
      archived,
      lastSeenAt: conversation!.lastSeenAt,
    });
    if (archived) {
      void navigate(props.listPath ?? "/", {
        state: {
          archivedConversation: conversation!,
        } satisfies ArchivedFromThreadState,
      });
    }
  };
  const pin = usePinThread(threadId);
  const joinOrLeave = useJoinOrLeaveThread(threadId);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const leave = useLeaveThread(threadId, {
    onSuccess: () => void navigate(props.listPath ?? "/", { replace: true }),
  });
  const delivery = useThreadDelivery(threadId);
  const rename = useRenameThread(threadId);
  const [renaming, setRenaming] = useState(false);
  const markRead = useMarkThreadRead(threadId);
  const [composerEngaged, setComposerEngaged] = useState(false);
  const engageComposer = useCallback(() => setComposerEngaged(true), []);
  const readAtOpen = useReadPositionAtOpen(detail.data, detail.fetchedDetail);
  const dropLink = useCallback(() => {
    setLinkStart(undefined);
    setStartAtLink(false);
    setMemoryJumpSeq(undefined);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(THREAD_EVENT_PARAM);
        next.delete(THREAD_MESSAGE_PARAM);
        next.delete(THREAD_TURN_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);
  const unreadCursor = opensAtUnread ? readAtOpen.unreadCursor : undefined;
  const aroundHistory = useHistoryAround({
    threadId,
    detail: detail.latest,
    onShowLatest: showLatestPage,
    ...(linkStart
      ? { onStartFailed: dropLink, start: linkStart }
      : unreadCursor
        ? {
            start: { around: unreadCursor },
            ...(readAtOpen.unreadPage
              ? { startPage: readAtOpen.unreadPage }
              : undefined),
          }
        : undefined),
  });
  const shownRef = useRef(detail.data);
  const holdShown = Boolean(
    shownRef.current &&
    (aroundHistory?.isPending ||
      (opensAtUnread && !linkStart && !detail.fetchedAtOpen)),
  );
  const transcriptPending =
    detail.isPending || Boolean(aroundHistory?.isPending && !shownRef.current);
  const history: TranscriptHistory = holdShown
    ? {
        ...detail,
        data: shownRef.current,
        hasPreviousPage: false,
        isLoadingPreviousPage: false,
        loadPreviousPage: () => {},
      }
    : (aroundHistory ?? detail);
  if (history.data) shownRef.current = history.data;
  const catchUp = useThreadCatchUp({
    threadId,
    events: history.data?.events,
    hasNewerPage: Boolean(history.newer),
    hasPreviousPage: history.hasPreviousPage,
    unread: holdShown ? undefined : readAtOpen.unread,
  });
  const feedConversation = conversations.find((item) => item.id === threadId);
  const conversation = applyPendingArchiveUpdate(
    threadFromDetail(detail.data) ?? feedConversation,
    props.pendingArchiveUpdate,
  );
  const conversationDetail = detail.data;
  const menuState = spaceRootMenuState(
    { conversation, detail: conversationDetail },
    spaceRoot ? rootSpace : undefined,
  );
  const archived = Boolean(menuState.conversation?.archivedAt);
  const archivePending = spaceRoot
    ? spaceActions.pending.archive
    : archive.isPending;
  const restore = () =>
    spaceRoot ? spaceActions.archive(false) : setArchived(false);
  const indicatorState = conversation
    ? statusIndicatorState(conversation)
    : undefined;
  const links = threadLinks(conversationDetail);
  const title =
    (spaceRoot ? rootSpace?.name : undefined) ??
    threadDetailTitle(detail.data) ??
    threadDisplayTitle(conversation);
  useDocumentTitle(detail.data || conversation ? title : undefined);
  const canReply =
    view === "rich" &&
    detail.data !== undefined &&
    detail.data.isParticipant &&
    detail.data.kind !== "task";
  const [replyFocusDoneKey, setReplyFocusDoneKey] = useState<string>();
  const replyFocus = readReplyFocus(location.state);
  const replyFocusRequest =
    replyFocus && location.key !== replyFocusDoneKey
      ? { draftFrom: replyFocus.draftFrom, key: location.key }
      : undefined;
  const transcript = history.data;
  const transcriptShown = !transcriptPending && Boolean(transcript);
  useEffect(() => {
    if (transcriptShown) recordContentShown("Conversation transcript shown");
  }, [threadId, transcriptShown]);
  const outlineEvents =
    transcript?.eventHistory.status === "available"
      ? transcript.events
      : undefined;
  const selectOutlineItem = (seq: number) => {
    setSearch("");
    setRevealSeq(seq);
    const start = unheldLinkStart(history.data?.events, { event: seq });
    if (start) setLinkStart(start);
  };
  const selectedEvent =
    transcript?.eventHistory.status === "expired"
      ? undefined
      : transcript?.events.find((event) => event.seq === selectedEventSeq);
  const live = threadTurnIsActive(detail.data, conversation);
  const setSelectedEventSeq = useCallback(
    (seq: number | undefined) => {
      setView("raw");
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete(THREAD_PREVIEW_PARAM);
          next.delete(THREAD_PREVIEW_EDIT_PARAM);
          next.delete(THREAD_TURN_PARAM);
          if (seq === undefined) next.delete(THREAD_EVENT_PARAM);
          else next.set(THREAD_EVENT_PARAM, String(seq));
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const onViewChange = useCallback(
    (value: TranscriptViewMode) => {
      if (value !== "raw" && eventOpen) {
        setSelectedEventSeq(undefined);
      }
      setTurnContext(undefined);
      setView(value);
    },
    [eventOpen, setSelectedEventSeq],
  );
  useRegisterMobileHeaderBack(
    view === "raw" ? "Back to thread" : undefined,
    () => onViewChange("rich"),
  );
  const openLink = useEffectEvent((link: ThreadLink) => {
    const start = unheldLinkStart(history.data?.events, link);
    if (start) setLinkStart(start);
    return Boolean(start);
  });
  const showQuestion = useCallback(
    (question: WaitingQuestion) =>
      setAskReveal((current) => ({
        ...question,
        version: (current?.version ?? 0) + 1,
      })),
    [],
  );
  const openAskTurn = useEffectEvent((itemId: string, turnId: string) => {
    const held = history.data?.events.some(
      (event) =>
        event.data.type === "tool_calls" &&
        event.data.calls.some(
          (call) => inboxItemIdFromToolCall(call) === itemId,
        ),
    );
    if (!held) openLink({ turn: turnId });
  });
  useEffect(() => {
    if (askReveal?.turnId) {
      openAskTurn(askReveal.itemId, askReveal.turnId);
    }
  }, [askReveal]);
  const askLinkId = searchParams.get(THREAD_ASK_PARAM) ?? undefined;
  const askLink = useInboxItemData(askLinkId).data;
  const showAskLink = useEffectEvent((item: InboxItemPayload) => {
    showQuestion({
      itemId: item.id,
      turnId: itemThreadId(item) === threadId ? item.addedByTurnId : undefined,
    });
    setSearchParams(
      (params) => {
        params.delete(THREAD_ASK_PARAM);
        return params;
      },
      { replace: true },
    );
  });
  useEffect(() => {
    if (askLink && askLink.id === askLinkId) showAskLink(askLink);
  }, [askLink, askLinkId]);
  useEffect(() => {
    if (linkedTurnId !== undefined) openLink({ turn: linkedTurnId });
    else if (selectedEventSeq !== undefined) {
      openLink({ event: selectedEventSeq });
    } else if (linkedMessageId !== undefined) {
      openLink({ message: linkedMessageId });
    } else if (linkedRowSeq !== undefined) {
      openLink({ event: linkedRowSeq });
    }
  }, [linkedMessageId, linkedRowSeq, linkedTurnId, selectedEventSeq]);
  const linkedTurnSeq = linkedTurnId
    ? turnStartedEventSeq(transcript?.events, linkedTurnId)
    : undefined;
  useEffect(() => {
    if (linkedTurnSeq !== undefined) setSelectedEventSeq(linkedTurnSeq);
  }, [linkedTurnSeq, setSelectedEventSeq]);
  useEffect(() => {
    if (memoryJumpSeq === undefined || !transcript || holdShown) return;
    if (openLink({ event: memoryJumpSeq })) return;
    const showRow = showRowRef.current;
    if (showRow) showMemoryRow(pageRef.current, memoryJumpSeq, showRow);
    setMemoryJumpSeq(undefined);
  }, [holdShown, memoryJumpSeq, transcript, view]);
  const eventLoading =
    eventOpen &&
    !selectedEvent &&
    (transcriptPending || holdShown || linkedTurnId !== undefined);
  const showEvent = Boolean(selectedEvent) || eventLoading;
  const events = transcript?.events;
  const eventRows = useMemo(
    () => (eventOpen && events ? eventLogRows(events) : []),
    [eventOpen, events],
  );
  const turnContextPanel = useMemo<TurnContextPanel>(
    () => ({
      openId: turnContext?.id,
      onToggle: (selection) => {
        setPreview(undefined);
        setTurnContext((current) =>
          current?.id === selection.id ? undefined : selection,
        );
      },
    }),
    [setPreview, turnContext?.id],
  );
  const requestPin = useCallback(() => {
    showLatestPage();
    setPinRequestVersion((version) => version + 1);
  }, [showLatestPage]);
  const closeEventDetails = () => {
    const trigger = eventDetailsTrigger(pageRef.current, selectedEventSeq);
    setSelectedEventSeq(undefined);
    trigger?.focus({ preventScroll: true });
  };
  const closeTurnContext = () => {
    const trigger = turnContextTrigger(pageRef.current, turnContext?.id);
    setTurnContext(undefined);
    trigger?.focus({ preventScroll: true });
  };

  const sidePanel = preview ? (
    <ArtifactCommentsContext value={artifactComments}>
      <ArtifactPreviewPanel
        card={preview}
        conversationId={threadId}
        editing={editing}
        onClose={() => setPreview(undefined)}
        lastEventSeq={props.detail.data?.events.at(-1)?.seq}
        onEditingChange={setEditing}
        working={conversation?.status === "working"}
      />
    </ArtifactCommentsContext>
  ) : (
    <>
      {detailsShown ? (
        <OpenArtifactPreviewContext value={setPreview}>
          <ThreadDetailsPanel
            conversation={conversation}
            threadId={threadId}
            detail={conversationDetail}
            highlightReview={reviewOpen}
            links={links}
            memoryList={memoryList}
            onClose={closeDetails}
            onOpenSubagent={subagent.open}
            onEditSpace={spaceActions.edit}
            onSelectMemory={(entry) => {
              if (view !== "rich") onViewChange("rich");
              setSearch("");
              setRevealSeq(entry.seq);
              setMemoryJumpSeq(entry.seq);
            }}
          />
        </OpenArtifactPreviewContext>
      ) : null}
      {showEvent ? (
        <ThreadEventDetails
          conversation={transcript}
          event={selectedEvent}
          onClose={closeEventDetails}
          onSelect={setSelectedEventSeq}
          {...adjacentEventLogSeqs(eventRows, selectedEventSeq)}
        />
      ) : null}
      {turnContext ? (
        <TranscriptSearchProvider query={search}>
          <TurnContextDetails
            actor={turnContext.actor}
            contexts={turnContext.contexts}
            key={turnContext.id}
            onClose={closeTurnContext}
            timestamp={turnContext.timestamp}
          />
        </TranscriptSearchProvider>
      ) : null}
      {showQuickQuestion && quickQuestion.thread ? (
        <QuickQuestionPanel
          threadId={threadId}
          error={quickQuestion.error}
          onClose={quickQuestion.close}
          onSubmit={quickQuestion.submit}
          pending={quickQuestion.pending}
          thread={quickQuestion.thread}
        />
      ) : null}
    </>
  );

  return (
    <div
      ref={pageRef}
      className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]"
    >
      <ThreadSidePanelLayout
        sideWidth={preview ? "preview" : "details"}
        side={
          preview ||
          detailsShown ||
          showEvent ||
          turnContext ||
          showQuickQuestion
            ? sidePanel
            : undefined
        }
      >
        <ChatLayout
          header={
            <ThreadHeader
              agentTree={conversationDetail?.agentTree}
              archived={archived}
              detailsClosedByReader={closedByReader}
              detailsOpen={showDetails}
              errors={[
                archive.error
                  ? (archive.error instanceof DashboardApiError &&
                      archive.error.apiError) ||
                    "Could not update archive state."
                  : "",
                pin.error ? "Could not update pin." : "",
                rename.error ? "Could not rename." : "",
                joinOrLeave.error ? "Could not join or leave." : "",
                leave.error ? "Could not leave." : "",
                delivery.error ? "Could not change Slack updates." : "",
              ].filter(Boolean)}
              onDetailsClick={() => {
                if (eventOpen) setSelectedEventSeq(undefined);
                else setPreview(undefined);
                setTurnContext(undefined);
                quickQuestion.close();
                if (showDetails) {
                  closeDetails();
                } else {
                  focusDetailsOnOpen.current = true;
                  openDetails();
                }
              }}
              icon={
                spaceRoot && detail.data ? (
                  <ThreadIcon
                    iconId={threadIconId(detail.data)}
                    name={title}
                    size="md"
                  />
                ) : null
              }
              forks={
                detail.data?.forkedFrom || detail.data?.forks?.length ? (
                  <ThreadForkLinks
                    forkedFrom={detail.data.forkedFrom}
                    forks={detail.data.forks}
                  />
                ) : null
              }
              menu={{
                actions: {
                  archive: () => {
                    if (archived) restore();
                    else if (spaceRoot) spaceActions.archive(true);
                    else if (!conversation!.parentThreadId) setArchived(true);
                    else setConfirmChildArchive(true);
                  },
                  continueInSlack: () => setContinueInSlackOpen(true),
                  delivery: (paused) => delivery.mutate(paused),
                  editSpace: spaceRoot ? spaceActions.edit : undefined,
                  eventLog: () => onViewChange(view === "raw" ? "rich" : "raw"),
                  leave: () => setConfirmLeave(true),
                  moveToSpace: () => setMovingToSpace(true),
                  pin: (pinned) => pin.mutate(pinned),
                  rename: () => setRenaming(true),
                  join: (joined) => joinOrLeave.mutate(joined),
                },
                conversation: menuState.conversation,
                threadId,
                detail: menuState.detail,
                eventLogOpen: view === "raw",
                getMarkdown: conversationDetail
                  ? async () =>
                      buildThreadMarkdown(
                        await detail.loadCompleteTranscript(),
                        conversation,
                      )
                  : undefined,
                pending: {
                  archive: archivePending,
                  delivery: delivery.isPending,
                  pin: pin.isPending,
                  join: joinOrLeave.isPending,
                },
              }}
              onSearchChange={setSearch}
              onViewChange={onViewChange}
              rename={{
                editing: renaming,
                onEditingChange: setRenaming,
                onSave: (next) => rename.mutate(next),
              }}
              privacy={
                <ThreadPrivacyChip visibility={conversation?.visibility} />
              }
              search={search}
              searchMatch={searchMatch}
              sidebarToggle={props.sidebarToggle}
              space={
                conversation?.space && !spaceRoot ? (
                  <SpaceChip className="shrink-0" space={conversation.space} />
                ) : null
              }
              state={
                indicatorState ? (
                  <StatusIndicator state={indicatorState} />
                ) : null
              }
              title={title}
              view={view}
            />
          }
          overlay={
            view === "rich" && !transcriptPending && outlineEvents ? (
              <ThreadOutline
                conversation={conversationDetail}
                threadId={threadId}
                events={outlineEvents}
                onSelect={selectOutlineItem}
                scrollRef={scrollRef}
              />
            ) : undefined
          }
          scrollMinTall
          scrollAriaLabel="Thread transcript"
          scrollRef={scrollRef}
          scrollClassName={
            view === "raw" ? "thin-scrollbar" : transcriptScrollClassName
          }
          scroll={
            <TranscriptColumn full={view === "raw"}>
              {transcriptPending ? (
                view === "raw" ? (
                  <ThreadEventLogLoading />
                ) : (
                  <TranscriptLoading />
                )
              ) : detail.error && !detail.data ? (
                <Card className="border-dashboard-border bg-dashboard-fill-soft p-4 font-sans text-xs leading-relaxed text-dashboard-text-muted">
                  {detail.error.message}
                </Card>
              ) : (
                <>
                  {detail.error ? (
                    <div className="mb-3 rounded-lg border border-amber-300/15 bg-amber-300/[0.045] px-3 py-2 font-sans text-xs text-amber-100/65">
                      Transcript refresh failed. Showing the latest available
                      data.
                    </div>
                  ) : null}
                  <OpenArtifactPreviewContext value={setPreview}>
                    <ThreadCatchUpContext value={catchUp}>
                      <Transcript
                        hasPreviousPage={history.hasPreviousPage}
                        historyError={history.historyError}
                        historyVersion={history.historyVersion}
                        lastReadSeq={detail.data?.readPosition?.lastReadSeq}
                        live={live}
                        loadingPreviousPage={history.isLoadingPreviousPage}
                        newerHistory={history.newer}
                        onLoadPreviousPage={history.loadPreviousPage}
                        onRead={holdShown ? undefined : markRead}
                        readEngaged={composerEngaged}
                        onSelectedEventSeqChange={setSelectedEventSeq}
                        pendingMessages={
                          history.newer ? undefined : detail.inlineMessages
                        }
                        pinRequestVersion={pinRequestVersion}
                        onShowQuestion={showQuestion}
                        revealAsk={askReveal}
                        linkedMessageId={linkedMessageId}
                        linkedRowSeq={
                          linkStart && "event" in linkStart
                            ? (aroundHistory?.shownSeq ?? linkedRowSeq)
                            : linkedRowSeq
                        }
                        revealSeq={revealSeq}
                        showRowRef={showRowRef}
                        responding={
                          !detail.error &&
                          !history.newer &&
                          threadShowsThinking(detail, answerAwaitsTurn)
                        }
                        onOpenSubagentTranscript={subagent.openTranscript}
                        search={search}
                        searchMatch={searchMatch.index}
                        onSearchMatches={searchMatch.setMatches}
                        selectedEventSeq={selectedEventSeq}
                        startAtLink={startAtLink}
                        startAtUnread={startAtUnread}
                        transcript={transcript}
                        turnContextPanel={turnContextPanel}
                        unread={holdShown ? undefined : readAtOpen.unread}
                        view={view}
                      />
                    </ThreadCatchUpContext>
                  </OpenArtifactPreviewContext>
                </>
              )}
            </TranscriptColumn>
          }
          dock={
            <ArtifactCommentsContext value={artifactComments}>
              <ThreadDock
                canReply={canReply}
                threadId={threadId}
                joining={joinOrLeave.isPending}
                onJoin={() => joinOrLeave.mutate(true)}
                onRestore={archived ? restore : undefined}
                restoring={archivePending}
                detail={detail}
                focusRequest={replyFocusRequest}
                hasNewerPage={Boolean(history.newer)}
                live={live}
                onEngage={engageComposer}
                onFocusRequestDone={setReplyFocusDoneKey}
                onPinRequest={requestPin}
                ref={replyRef}
                view={view}
              />
            </ArtifactCommentsContext>
          }
        />
      </ThreadSidePanelLayout>
      {confirmChildArchive ? (
        <ArchiveChildDialog
          hasChildren={Boolean(detail.data?.childAgentTotals?.count)}
          onClose={() => setConfirmChildArchive(false)}
          onConfirm={() => {
            setConfirmChildArchive(false);
            setArchived(true);
          }}
        />
      ) : null}
      {confirmLeave ? (
        <LeaveThreadDialog
          onClose={() => setConfirmLeave(false)}
          onConfirm={() => {
            setConfirmLeave(false);
            leave.mutate();
          }}
        />
      ) : null}
      <QuickQuestionSelectionButton
        onAsk={(selection) => {
          if (eventOpen) setSelectedEventSeq(undefined);
          else setPreview(undefined);
          setTurnContext(undefined);
          quickQuestion.open(selection);
        }}
        onRespond={
          canReply ? (quote) => replyRef.current?.appendText(quote) : undefined
        }
        rootRef={pageRef}
      />
      {subagent.drawer}
      {continueInSlackOpen ? (
        <ContinueInSlackDialog
          threadId={threadId}
          onClose={() => setContinueInSlackOpen(false)}
        />
      ) : null}
      {spaceActions.dialogs}
      {movingToSpace ? (
        <MoveToSpaceDialog
          threadId={threadId}
          current={conversation?.space ?? null}
          onClose={() => setMovingToSpace(false)}
        />
      ) : null}
    </div>
  );
}
