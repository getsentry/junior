import { conversationTurnIsActive } from "../../conversations/turnActivity";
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
  type ConversationFeed,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";

import type { ConversationData } from "../../conversations/queries";
import { ConversationSidePanelLayout } from "../../conversations/ConversationSidePanelLayout";
import {
  applyPendingArchiveUpdate,
  useArchiveConversation,
  type ArchivedFromConversationState,
  type PendingArchiveConversationUpdate,
} from "../../conversations/conversationArchive";
import { usePinConversation } from "../../conversations/usePinConversation";
import { useJoinOrLeaveConversation } from "../../conversations/useJoinOrLeaveConversation";
import { useLeaveConversation } from "../../conversations/useLeaveConversation";
import { LeaveConversationDialog } from "../../conversations/LeaveConversationDialog";
import { useConversationDelivery } from "../../conversations/useConversationDelivery";
import { useRenameConversation } from "../../conversations/useRenameConversation";
import { conversationShowsThinking } from "../../conversations/transcript";
import { useAnswerAwaitsTurn } from "../../inbox/viewerItemActions";
import {
  ConversationCatchUpContext,
  useConversationCatchUp,
} from "../../conversations/conversationCatchUpState";
import { buildConversationMarkdown } from "../../markdownExport";
import {
  CONVERSATION_ASK_PARAM,
  CONVERSATION_EVENT_PARAM,
  CONVERSATION_MESSAGE_PARAM,
  CONVERSATION_TURN_PARAM,
  parseConversationEventSeq,
  parseTranscriptRowHash,
  readOpenEventLog,
  readReplyFocus,
  turnStartedEventSeq,
} from "../../conversations/conversationRoutes";
import { ConversationHeader } from "./ConversationHeader";
import { eventDetailsTrigger, turnContextTrigger } from "./panelTriggers";
import { ContinueInSlackDialog } from "../../conversations/ContinueInSlackDialog";
import { MoveToSpaceDialog } from "../../spaces/MoveToSpaceDialog";
import { isSpaceRoot, spaceRootMenuState } from "../../spaces/spaceRoot";
import { useSpaceActions } from "../../spaces/SpaceActions";
import { useSpaceData } from "../../spaces/queries";
import { SpaceChip } from "../../spaces/SpaceChip";
import { ConversationIcon } from "../../conversations/ConversationIcon";
import { conversationIconId } from "../../conversations/conversationIconMark";
import { ConversationDetailsPanel } from "./ConversationDetailsPanel";
import { ConversationDock } from "./ConversationDock";
import { useConversationDetailsOpen } from "./useConversationDetailsOpen";
import { useZenMode } from "../../components/layout/PaneNav";
import { useReportEventLogShown } from "../../components/paletteEventLog";
import {
  showMemoryRow,
  useConversationMemories,
} from "../../conversations/conversationMemory";
import { ConversationEventDetails } from "../../conversations/ConversationEventDetails";
import { ConversationEventLogLoading } from "../../conversations/ConversationEventLog";
import {
  adjacentEventLogSeqs,
  eventLogRows,
} from "../../conversations/eventLog";
import {
  TranscriptSearchProvider,
  useTranscriptSearchMatch,
} from "../../conversations/transcriptSearch";
import {
  TurnContextDetails,
  type TurnContextPanel,
  type TurnContextSelection,
} from "../../conversations/TranscriptTurnContextView";
import { DashboardApiError } from "../../http";
import { ConversationForkLinks } from "../../conversations/ConversationForkLinks";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../../conversations/StatusIndicator";
import { useInboxItemData } from "../../inbox/queries";
import type { WaitingQuestion } from "../../inbox/WaitingQuestions";
import {
  itemConversationId,
  inboxItemIdFromToolCall,
} from "../../inbox/inboxItemFormat";
import { conversationLinks } from "../../conversations/ConversationLinkedWork";
import { ConversationPrivacyChip } from "../../conversations/ConversationMeta";
import {
  buildConversations,
  conversationDetailTitle,
  conversationDisplayTitle,
  conversationFromDetail,
} from "../../format";
import { useDocumentTitle } from "../../documentTitle";
import { Card } from "../../components/layout/Card";
import { useRegisterMobileHeaderBack } from "../../components/layout/DashboardChrome";
import { ArchiveChildDialog } from "../../conversations/ArchiveChildDialog";
import {
  ChatLayout,
  TranscriptColumn,
  transcriptScrollClassName,
} from "../../conversations/ChatLayout";
import type { ConversationComposerHandle } from "../../conversations/ConversationComposer";
import {
  ConversationOutline,
  useConversationOutline,
} from "../../conversations/ConversationOutline";
import {
  QuickQuestionPanel,
  QuickQuestionSelectionButton,
  useQuickQuestionThread,
} from "../../conversations/QuickQuestion";
import { Transcript } from "../../conversations/TranscriptView";
import type { ShowTranscriptRow } from "../../conversations/transcriptBottomPinning";
import type { TranscriptAskReveal } from "../../conversations/ConversationTranscript";
import {
  readConversationStartPosition,
  useMarkConversationRead,
  useReadPositionAtOpen,
} from "../../conversations/transcriptReadPosition";
import { TranscriptLoading } from "../../conversations/TranscriptLoading";
import { recordContentShown } from "../../sentry";
import {
  readConversationLink,
  unheldLinkStart,
  useHistoryAround,
  type ConversationLink,
  type TranscriptHistory,
} from "../../conversations/transcriptAroundHistory";
import type { TranscriptViewMode } from "../../conversations/transcriptRenderModel";
import {
  ArtifactPreviewPanel,
  OpenArtifactPreviewContext,
} from "../../conversations/ArtifactPreviewPanel";
import { ArtifactCommentsContext } from "../../conversations/artifactComments";
import { useArtifactPreview } from "../../conversations/useArtifactPreview";
import { useSubagentDrawer } from "./useSubagentDrawer";

export { liveModelId } from "../../conversations/ConversationMeta";

/** Render the selected conversation transcript inside the workspace. */
export function ConversationPage(props: {
  conversationId: string;
  data?: { conversations: ConversationFeed } | undefined;
  /**
   * This Conversation's data. The shell fetches it, so a direct load does
   * not wait for the dashboard core reads, and each visit fetches it once.
   */
  detail: ConversationData;
  /** The list this page opened from. An archive goes back to it. */
  listPath?: string | undefined;
  pendingArchiveUpdate?: PendingArchiveConversationUpdate | undefined;
  sidebarToggle?: ReactNode;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const showRowRef = useRef<ShowTranscriptRow>(null);
  const replyRef =
    useRef<Pick<ConversationComposerHandle, "appendText" | "focus">>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusDetailsOnOpen = useRef(false);
  const subagent = useSubagentDrawer();
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL owns the open event log entry so readers can share that link.
  const selectedEventSeq = parseConversationEventSeq(
    searchParams.get(CONVERSATION_EVENT_PARAM),
  );
  // A linked Turn opens the event that started it. Until that event is
  // found, it acts like a linked event that is still loading.
  const linkedTurnId = searchParams.get(CONVERSATION_TURN_PARAM) ?? undefined;
  const linkedMessageId =
    searchParams.get(CONVERSATION_MESSAGE_PARAM) ?? undefined;
  const eventOpen =
    selectedEventSeq !== undefined || linkedTurnId !== undefined;
  const { closeDetails, closedByReader, detailsOpen, openDetails, reviewOpen } =
    useConversationDetailsOpen(eventOpen);
  const [turnContext, setTurnContext] = useState<TurnContextSelection>();
  // An open dev preview covers the other side panels until it closes.
  const [preview, setPreview, artifactComments] = useArtifactPreview(
    props.conversationId,
    props.detail.data,
  );
  // A memory chosen in details waits here until its transcript row renders.
  const [memoryJumpSeq, setMemoryJumpSeq] = useState<number>();
  // The transcript mounts only rows near the viewport. The rows of the last
  // memory or outline jump stay mounted, so the jump finds its row.
  const [revealSeq, setRevealSeq] = useState<number>();
  // The question whose transcript card shows, and the Turn that
  // asked it, so a row outside the loaded pages can load.
  const [askReveal, setAskReveal] = useState<
    TranscriptAskReveal & { turnId?: string | undefined }
  >();
  // The page stays mounted across Conversations. Reveal state belongs to one.
  const [revealConversationId, setRevealConversationId] = useState(
    props.conversationId,
  );
  if (revealConversationId !== props.conversationId) {
    setRevealConversationId(props.conversationId);
    setPreview(undefined);
    setMemoryJumpSeq(undefined);
    setRevealSeq(undefined);
    setAskReveal(undefined);
  }
  const quickQuestion = useQuickQuestionThread(props.conversationId);
  // Event details and turn context also show over a Quick question.
  const showQuickQuestion =
    Boolean(quickQuestion.thread) && !eventOpen && !turnContext;
  const spaceRoot = isSpaceRoot(props.detail.data);
  const spaceId = props.detail.data?.space?.id;
  // A Space root's name and archive are its Space's, so its menu acts on the
  // Space. Its Participants are its own, like any root.
  const rootSpace = useSpaceData(spaceRoot ? spaceId : undefined).data;
  const spaceActions = useSpaceActions(rootSpace);
  const showDetails =
    detailsOpen &&
    !eventOpen &&
    !turnContext &&
    !quickQuestion.thread &&
    !preview;
  // Zen mode hides details without changing the choice, so leaving it
  // brings them back.
  const zen = useZenMode();
  const detailsShown = showDetails && !zen.active;
  useLayoutEffect(() => {
    if (!showDetails || !focusDetailsOnOpen.current) return;
    focusDetailsOnOpen.current = false;
    // The inline opener leaves the tab order while details are visible.
    pageRef.current
      ?.querySelector<HTMLButtonElement>('[data-slot="details-panel-close"]')
      ?.focus({ preventScroll: true });
  }, [showDetails]);
  // A sidebar row menu opens the event log with navigation state. The page
  // can be open already, so each new navigation asks once.
  const location = useLocation();
  // A `#event-<seq>` link shows the transcript row that holds that event.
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
  const conversationId = props.conversationId;
  const summaries = props.data?.conversations.conversations ?? [];
  const conversations = buildConversations(summaries);
  // The page keeps the start preference from when the Conversation opened.
  const [startAtUnread] = useState(
    () => readConversationStartPosition() === "unread",
  );
  // A link at open shows its row, so the transcript does not open at the
  // latest message or the read position, unless the link fails first.
  const [startAtLink, setStartAtLink] = useState(
    () => readConversationLink(searchParams, location.hash) !== undefined,
  );
  const detail = props.detail;
  const answerAwaitsTurn = useAnswerAwaitsTurn(conversationId, detail.snapshot);
  // Jump to latest, a send, or the mobile keyboard skips the newer pages for
  // the rest of the visit. It can come before the unread page loads.
  const [showLatest, setShowLatest] = useState(false);
  // A link at open wins over the read position. When the loaded rows hold
  // the link, the transcript keeps them and does not page to the read
  // position.
  const opensAtUnread = startAtUnread && !showLatest && !startAtLink;
  // A linked row that the transcript does not hold. The transcript opens at
  // the page around it until the reader jumps to the latest. A link at open
  // starts there, so the first render reads no other page.
  const [linkStart, setLinkStart] = useState(() => {
    const link = readConversationLink(searchParams, location.hash);
    return link && unheldLinkStart(detail.data?.events, link);
  });
  const showLatestPage = useCallback(() => {
    setShowLatest(true);
    setLinkStart(undefined);
  }, []);
  const memoryList = useConversationMemories(conversationId).data;
  // The outline needs only the id, so it starts with the page's other
  // reads, not after the transcript's first render, which can be slower.
  useConversationOutline(
    conversationId,
    view === "rich" &&
      (detail.data?.eventHistory.status ?? "available") === "available",
  );
  const archive = useArchiveConversation(conversationId);
  const [confirmChildArchive, setConfirmChildArchive] = useState(false);
  const navigate = useNavigate();
  const setArchived = (archived: boolean) => {
    archive.mutate({
      archived,
      lastSeenAt: conversation!.lastSeenAt,
    });
    // Archiving hides this conversation, so go back to its list at once.
    // The mutation keeps running after this page unmounts.
    if (archived) {
      void navigate(props.listPath ?? "/", {
        state: {
          archivedConversation: conversation!,
        } satisfies ArchivedFromConversationState,
      });
    }
  };
  const pin = usePinConversation(conversationId);
  const joinOrLeave = useJoinOrLeaveConversation(conversationId);
  const [confirmLeave, setConfirmLeave] = useState(false);
  // Leaving removes access, so go back to the list once it is done.
  const leave = useLeaveConversation(conversationId, {
    onSuccess: () => void navigate(props.listPath ?? "/", { replace: true }),
  });
  const delivery = useConversationDelivery(conversationId);
  const rename = useRenameConversation(conversationId);
  const [renaming, setRenaming] = useState(false);
  const markRead = useMarkConversationRead(conversationId);
  // Focus or a click in the composer counts as reading, like transcript input.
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
        next.delete(CONVERSATION_EVENT_PARAM);
        next.delete(CONVERSATION_MESSAGE_PARAM);
        next.delete(CONVERSATION_TURN_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);
  const unreadCursor = opensAtUnread ? readAtOpen.unreadCursor : undefined;
  const aroundHistory = useHistoryAround({
    conversationId,
    // Cached earlier pages from a past visit would look like newer events.
    detail: detail.latest,
    onShowLatest: showLatestPage,
    // A link that fails to load is dropped. The transcript goes back to
    // where it was.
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
  // The transcript on screen, so it can stay while the next one loads. The
  // page is keyed by Conversation, so at open this is the cached copy.
  const shownRef = useRef(detail.data);
  // A reader far behind sees the events from their read position, and a
  // link shows the events around its row. Others see the latest page and
  // the pages before it. The transcript on screen stays until this visit's
  // fetch tells where to open and the page around that row loads. It loads
  // no earlier pages and shows no marker: at open, both would come from the
  // cached read position. It reports no reads, because it can sit at rows
  // the reader has not read yet. Then the transcript opens at the row, if
  // the reader has not moved.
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
  const catchUp = useConversationCatchUp({
    conversationId,
    events: history.data?.events,
    hasNewerPage: Boolean(history.newer),
    hasPreviousPage: history.hasPreviousPage,
    unread: holdShown ? undefined : readAtOpen.unread,
  });
  const feedConversation = conversations.find(
    (item) => item.id === conversationId,
  );
  const conversation = applyPendingArchiveUpdate(
    conversationFromDetail(detail.data) ?? feedConversation,
    props.pendingArchiveUpdate,
  );
  const conversationDetail = detail.data;
  const menuState = spaceRootMenuState(
    { conversation, detail: conversationDetail },
    spaceRoot ? rootSpace : undefined,
  );
  // A Space root's archive is its Space's.
  const archived = Boolean(menuState.conversation?.archivedAt);
  const archivePending = spaceRoot
    ? spaceActions.pending.archive
    : archive.isPending;
  const restore = () =>
    spaceRoot ? spaceActions.archive(false) : setArchived(false);
  const indicatorState = conversation
    ? statusIndicatorState(conversation)
    : undefined;
  const links = conversationLinks(conversationDetail);
  // A Space root's title is its Space's name.
  const title =
    (spaceRoot ? rootSpace?.name : undefined) ??
    conversationDetailTitle(detail.data) ??
    conversationDisplayTitle(conversation);
  useDocumentTitle(detail.data || conversation ? title : undefined);
  // A Task takes input only from its parent agent, and it runs without
  // interactive auth, so it has no approval to show. Only a Participant
  // posts (`canAddConversationMessages` in the API). A reader of a public
  // root Joins first.
  const canReply =
    view === "rich" &&
    detail.data !== undefined &&
    detail.data.isParticipant &&
    detail.data.kind !== "task";
  // A navigation can ask for the reply box. Ask the footer once for it, so
  // coming back from the event log does not focus it again.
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
  }, [conversationId, transcriptShown]);
  const outlineEvents =
    transcript?.eventHistory.status === "available"
      ? transcript.events
      : undefined;
  const selectOutlineItem = (seq: number) => {
    // Search can hide the row.
    setSearch("");
    setRevealSeq(seq);
    // The outline lists messages that the loaded rows do not hold. Then the
    // transcript opens at the page around the message.
    const start = unheldLinkStart(history.data?.events, { event: seq });
    if (start) setLinkStart(start);
  };
  const selectedEvent =
    transcript?.eventHistory.status === "expired"
      ? undefined
      : transcript?.events.find((event) => event.seq === selectedEventSeq);
  // History and mailbox use the same deferred server snapshot.
  const live = conversationTurnIsActive(detail.data, conversation);
  const setSelectedEventSeq = useCallback(
    (seq: number | undefined) => {
      if (seq !== undefined) setPreview(undefined);
      // Keep the event log after close, even when a link opened the page.
      setView("raw");
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete(CONVERSATION_TURN_PARAM);
          if (seq === undefined) next.delete(CONVERSATION_EVENT_PARAM);
          else next.set(CONVERSATION_EVENT_PARAM, String(seq));
          return next;
        },
        { replace: true },
      );
    },
    [setPreview, setSearchParams],
  );
  const onViewChange = useCallback(
    (value: TranscriptViewMode) => {
      if (value !== "raw" && eventOpen) {
        setSelectedEventSeq(undefined);
      }
      // Turn context belongs to a message in the Conversation view.
      setTurnContext(undefined);
      setView(value);
    },
    [eventOpen, setSelectedEventSeq],
  );
  // The event log sits inside its Conversation, so mobile back leaves it.
  useRegisterMobileHeaderBack(
    view === "raw" ? "Back to conversation" : undefined,
    () => onViewChange("rich"),
  );
  // A linked event, Turn, or memory can be outside the loaded rows. Then the
  // transcript opens at the page around it, which the server finds by the
  // event seq or Turn id. Only a new link does this, so a reader who jumps to
  // the latest stays there. Returns false when the loaded rows hold the link.
  const openLink = useEffectEvent((link: ConversationLink) => {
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
  // A question that the reader moves to can sit outside the loaded rows.
  // Then the transcript opens at the page around its Turn, like a link.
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
  // An Inbox link names the ask it opens for. Its record shows like a
  // question the reader moves to, once, and the link drops the param.
  const askLinkId = searchParams.get(CONVERSATION_ASK_PARAM) ?? undefined;
  const askLink = useInboxItemData(askLinkId).data;
  const showAskLink = useEffectEvent((item: InboxItemPayload) => {
    showQuestion({
      itemId: item.id,
      // A child Conversation can add an item to this one. Its Turn is not
      // in this transcript.
      turnId:
        itemConversationId(item) === conversationId
          ? item.addedByTurnId
          : undefined,
    });
    setSearchParams(
      (params) => {
        params.delete(CONVERSATION_ASK_PARAM);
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
  // Replace a found Turn link with a link to its first event.
  const linkedTurnSeq = linkedTurnId
    ? turnStartedEventSeq(transcript?.events, linkedTurnId)
    : undefined;
  useEffect(() => {
    if (linkedTurnSeq !== undefined) setSelectedEventSeq(linkedTurnSeq);
  }, [linkedTurnSeq, setSelectedEventSeq]);
  // Show a chosen memory's Turn once the page around its event loads.
  useEffect(() => {
    if (memoryJumpSeq === undefined || !transcript || holdShown) return;
    if (openLink({ event: memoryJumpSeq })) return;
    const showRow = showRowRef.current;
    if (showRow) showMemoryRow(pageRef.current, memoryJumpSeq, showRow);
    setMemoryJumpSeq(undefined);
  }, [holdShown, memoryJumpSeq, transcript, view]);
  // Keep the panel while the transcript or a linked event loads, and for the
  // render before a found Turn link becomes an event link.
  const eventLoading =
    eventOpen &&
    !selectedEvent &&
    (transcriptPending || holdShown || linkedTurnId !== undefined);
  const showEvent = Boolean(selectedEvent) || eventLoading;
  // Step through the rows that the event log shows. The new UI's log has no
  // search, so the transcript search must not filter them.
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
        onClose={() => setPreview(undefined)}
      />
    </ArtifactCommentsContext>
  ) : (
    <>
      {detailsShown ? (
        <ConversationDetailsPanel
          conversation={conversation}
          conversationId={conversationId}
          detail={conversationDetail}
          highlightReview={reviewOpen}
          links={links}
          memoryList={memoryList}
          onClose={closeDetails}
          onOpenSubagent={subagent.open}
          onEditSpace={spaceActions.edit}
          onSelectMemory={(entry) => {
            // Memory rows show only in the Conversation view, and search
            // can hide them.
            if (view !== "rich") onViewChange("rich");
            setSearch("");
            setRevealSeq(entry.seq);
            setMemoryJumpSeq(entry.seq);
          }}
        />
      ) : null}
      {showEvent ? (
        <ConversationEventDetails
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
          conversationId={conversationId}
          error={quickQuestion.error}
          onClose={quickQuestion.close}
          onSubmit={quickQuestion.submit}
          pending={quickQuestion.pending}
          thread={quickQuestion.thread}
        />
      ) : null}
    </>
  );

  // Pin the transcript to one row. The mobile sheet slot is a grid item too, and
  // an implicit row for it took height from short transcripts.
  return (
    <div
      ref={pageRef}
      className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]"
    >
      <ConversationSidePanelLayout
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
            <ConversationHeader
              agentTree={conversationDetail?.agentTree}
              archived={archived}
              detailsClosedByReader={closedByReader}
              detailsOpen={showDetails}
              errors={[
                // A refused restore names the archived ancestor to restore
                // first.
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
                setTurnContext(undefined);
                setPreview(undefined);
                quickQuestion.close();
                if (showDetails) {
                  closeDetails();
                } else {
                  focusDetailsOnOpen.current = true;
                  openDetails();
                }
              }}
              icon={
                // A Space's root shows the icon that its Space shows
                // elsewhere. No other Conversation shows its icon yet.
                spaceRoot && detail.data ? (
                  <ConversationIcon
                    iconId={conversationIconId(detail.data)}
                    name={title}
                    size="md"
                  />
                ) : null
              }
              forks={
                detail.data?.forkedFromConversationId ||
                detail.data?.forks?.length ? (
                  <ConversationForkLinks
                    forkedFromConversationId={
                      detail.data.forkedFromConversationId
                    }
                    forkedFromTitle={detail.data.forkedFromTitle}
                    forks={detail.data.forks}
                  />
                ) : null
              }
              menu={{
                actions: {
                  archive: () => {
                    if (archived) restore();
                    else if (spaceRoot) spaceActions.archive(true);
                    else if (!conversation!.parentConversationId)
                      setArchived(true);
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
                conversationId,
                detail: menuState.detail,
                eventLogOpen: view === "raw",
                getMarkdown: conversationDetail
                  ? async () =>
                      buildConversationMarkdown(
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
                <ConversationPrivacyChip
                  visibility={conversation?.visibility}
                />
              }
              search={search}
              searchMatch={searchMatch}
              sidebarToggle={props.sidebarToggle}
              space={
                // A Space's root is its Space, so it links to no Space.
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
              <ConversationOutline
                conversation={conversationDetail}
                conversationId={conversationId}
                events={outlineEvents}
                onSelect={selectOutlineItem}
                scrollRef={scrollRef}
              />
            ) : undefined
          }
          scrollMinTall
          scrollAriaLabel="Conversation transcript"
          scrollRef={scrollRef}
          scrollClassName={
            view === "raw" ? "thin-scrollbar" : transcriptScrollClassName
          }
          scroll={
            <TranscriptColumn full={view === "raw"}>
              {transcriptPending ? (
                view === "raw" ? (
                  <ConversationEventLogLoading />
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
                    <ConversationCatchUpContext value={catchUp}>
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
                        // Sends and the thinking row belong after the latest event.
                        pendingMessages={
                          history.newer ? undefined : detail.inlineMessages
                        }
                        pinRequestVersion={pinRequestVersion}
                        onShowQuestion={showQuestion}
                        revealAsk={askReveal}
                        linkedMessageId={linkedMessageId}
                        linkedRowSeq={
                          // A link past the last event shows the row that its
                          // read lands on.
                          linkStart && "event" in linkStart
                            ? (aroundHistory?.shownSeq ?? linkedRowSeq)
                            : linkedRowSeq
                        }
                        revealSeq={revealSeq}
                        showRowRef={showRowRef}
                        responding={
                          !detail.error &&
                          !history.newer &&
                          conversationShowsThinking(detail, answerAwaitsTurn)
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
                    </ConversationCatchUpContext>
                  </OpenArtifactPreviewContext>
                </>
              )}
            </TranscriptColumn>
          }
          dock={
            <ArtifactCommentsContext value={artifactComments}>
              <ConversationDock
                canReply={canReply}
                conversationId={conversationId}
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
      </ConversationSidePanelLayout>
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
        <LeaveConversationDialog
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
          setTurnContext(undefined);
          setPreview(undefined);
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
          conversationId={conversationId}
          onClose={() => setContinueInSlackOpen(false)}
        />
      ) : null}
      {spaceActions.dialogs}
      {movingToSpace ? (
        <MoveToSpaceDialog
          conversationId={conversationId}
          current={conversation?.space ?? null}
          onClose={() => setMovingToSpace(false)}
        />
      ) : null}
    </div>
  );
}
