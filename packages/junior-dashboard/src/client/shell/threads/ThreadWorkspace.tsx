import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import { ArrowLeft, Globe2, LockKeyhole } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import {
  Link,
  Navigate,
  NavigationType,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from "react-router";

import { InboxList } from "../../inbox/InboxList";
import {
  useInboxReturnPath,
  useShowComposer,
} from "../../inbox/inboxListState";
import { InboxNav } from "../../inbox/InboxNav";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { useThreadActionToasts } from "../../threads/threadActionToasts";
import { useThreadPageArchiveResult } from "../../threads/threadArchive";
import {
  ThreadComposer,
  type ThreadComposerHandle,
} from "../../threads/ThreadComposer";
import { touchKeyboardMatches } from "../../threads/touchKeyboard";
import { useInboxThreads } from "../../threads/useInboxThreads";
import { useCreateThread, type ThreadData } from "../../threads/queries";
import { prefetchThreadDetail } from "../../threads/threadPrefetch";
import {
  newThreadDraftId,
  NewThreadPending,
  type PendingNewThread,
} from "./NewThreadPending";
import {
  restoreStoredDraftText,
  takeStoredDraftText,
} from "../../threads/ThreadComposer";
import {
  threadPath,
  FOCUS_REPLY_STATE,
  readReplyFocus,
  COMPOSER_PATH,
} from "../../threads/threadRoutes";
import { usePushNotificationsTip } from "../../notifications/pushNotificationsTip";
import { cn } from "../../styles";
import { ThreadPage } from "./ThreadPage";
import { FeedThreads, feedThreadsById } from "../../threads/feedThreads";
import { UnsentAnswersProvider } from "../../inbox/UnsentAnswers";
import { useSidebarFits } from "../../threads/threadSidebarLayout";
import {
  ListPane,
  PaneCollapsedControls,
} from "../../components/layout/PaneNav";
import {
  isOldAutomationsPath,
  returnPathLabel,
} from "../../components/layout/paneRows";
import { HomeSummary } from "./HomeSummary";
import { useNewThreadShortcutText } from "../../threads/newThreadShortcut";

export function ThreadWorkspace(props: { detail: ThreadData }) {
  const { showArchiveError, showArchived } = useThreadActionToasts();
  useThreadPageArchiveResult(showArchived, showArchiveError);
  const sidebarFits = useSidebarFits();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const composing = location.pathname === COMPOSER_PATH;
  const params = useParams();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const selectedId = params["threadId"];
  const home = !selectedId;
  const { conversations, feed, pendingArchiveUpdates } = useInboxThreads();
  const returnPath = useInboxReturnPath();
  const createConversation = useCreateThread();
  const offerPushNotifications = usePushNotificationsTip();
  const [pendingCreate, setPendingCreate] = useState<PendingNewThread>();
  if (!home && pendingCreate) setPendingCreate(undefined);
  const queryClient = useQueryClient();
  const createComposer = useRef<ThreadComposerHandle>(null);
  const newConversationShortcut = useNewThreadShortcutText();
  const openCreate = () => {
    createConversation.reset();
    if (!composing) void navigate(COMPOSER_PATH, { state: FOCUS_REPLY_STATE });
    else createComposer.current?.focus();
  };

  const feedThreads = useMemo(
    () => feedThreadsById(conversations),
    [conversations],
  );

  const homeVisit = useRef<AbortSignal>(undefined);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  useEffect(() => {
    if (!home) return;
    const visit = new AbortController();
    homeVisit.current = visit.signal;
    return () => visit.abort();
  }, [home]);

  const showComposer = useShowComposer();
  const typeRequested = composing && Boolean(readReplyFocus(location.state));
  const resetCreate = createConversation.reset;
  useEffect(() => {
    if (!home || !composing) return;
    const first = showComposer();
    const returned =
      (!first || navigationType === NavigationType.Push) && !typeRequested;
    if (typeRequested) {
      resetCreate();
      void navigate(`${location.pathname}${location.search}`, {
        replace: true,
        state: null,
      });
    }
    if (returned && touchKeyboardMatches()) return;
    createComposer.current?.focus();
  }, [
    composing,
    home,
    location.pathname,
    location.search,
    navigate,
    navigationType,
    resetCreate,
    showComposer,
    typeRequested,
  ]);

  const createView = (
    <NewThreadView
      composerRef={createComposer}
      error={
        createConversation.error
          ? "Message failed to send. Try again."
          : undefined
      }
      onSubmit={async (message, idempotencyKey, visibility, files) => {
        const visit = homeVisit.current;
        const pendingDraftId = newThreadDraftId(idempotencyKey);
        setPendingCreate({
          createdAt: new Date().toISOString(),
          idempotencyKey,
          files,
          message,
          visibility,
        });
        let accepted;
        try {
          accepted = await createConversation.mutateAsync({
            idempotencyKey,
            message,
            files,
            visibility,
          });
        } catch (error) {
          flushSync(() => setPendingCreate(undefined));
          takeStoredDraftText(pendingDraftId);
          throw error;
        }
        await prefetchThreadDetail(queryClient, accepted.threadId);
        const left = visit?.aborted;
        if (left && selectedIdRef.current !== accepted.threadId) {
          restoreStoredDraftText(
            accepted.threadId,
            takeStoredDraftText(pendingDraftId),
          );
          return;
        }
        await navigate(threadPath(accepted.threadId), {
          flushSync: true,
          replace: left,
          state: { ...FOCUS_REPLY_STATE, draftFrom: pendingDraftId },
        });
        offerPushNotifications();
      }}
    />
  );

  const homePane = (
    <main
      className={cn(
        "h-full min-h-0 w-full overflow-hidden",
        sidebarFits
          ? "grid-rows-[auto_minmax(0,1fr)]"
          : "grid-rows-[minmax(0,1fr)]",
        pendingCreate ? "hidden" : "grid",
      )}
      data-file-drop-zone=""
    >
      <div
        className={cn(
          "flex h-header items-center gap-1 pl-6",
          !sidebarFits && "hidden",
        )}
      >
        <PaneCollapsedControls />
        <BackToList />
      </div>
      <div className="grid min-h-0 place-items-center overflow-y-auto overscroll-contain px-4 pb-48 [scrollbar-gutter:stable_both-edges] sm:px-6">
        {createView}
      </div>
    </main>
  );
  const listPane =
    !sidebarFits && !searchParams.has("view") ? (
      <section aria-label="Inbox" className="relative h-full min-h-0">
        <InboxNav phone />
        <PhoneNewButton onClick={openCreate} />
      </section>
    ) : (
      <div className="relative h-full min-h-0">
        <InboxList
          error={feed.isFetchNextPageError ? undefined : feed.error?.message}
          phone={!sidebarFits}
        />
        {sidebarFits ? null : <PhoneNewButton onClick={openCreate} />}
      </div>
    );

  useEffect(() => {
    if (!selectedId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat)
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [data-escape-scope]",
        ) ||
        document.querySelector(ESCAPE_OWNERS)
      )
        return;
      void navigate(returnPath);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [navigate, returnPath, selectedId]);

  if (isOldAutomationsPath(location))
    return <Navigate replace to="/automations" />;

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-dashboard-bg">
      {sidebarFits ? (
        <ListPane
          newAction={{
            label: "New thread",
            onClick: openCreate,
            shortcut: newConversationShortcut,
          }}
          scrollList="destinations"
        >
          <InboxNav
            selectedConversationId={selectedId}
            selectedSpaceId={props.detail.data?.space?.id}
          />
        </ListPane>
      ) : null}
      <div className="h-full min-h-0 min-w-0 flex-1">
        {home ? (composing ? homePane : listPane) : null}
        {selectedId || pendingCreate ? (
          <section
            aria-busy={home || undefined}
            aria-label="Selected thread"
            className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden bg-dashboard-bg"
          >
            {selectedId ? (
              <UnsentAnswersProvider threadId={selectedId} key={selectedId}>
                <FeedThreads value={feedThreads}>
                  <ThreadPage
                    threadId={selectedId}
                    detail={props.detail}
                    listPath={returnPath}
                    data={
                      feed.data
                        ? {
                            conversations: feed.data,
                          }
                        : undefined
                    }
                    pendingArchiveUpdate={pendingArchiveUpdates.find(
                      (update) => update.threadId === selectedId,
                    )}
                    sidebarToggle={
                      <span className="flex items-center gap-1">
                        <PaneCollapsedControls />
                        <BackToList />
                      </span>
                    }
                  />
                </FeedThreads>
              </UnsentAnswersProvider>
            ) : pendingCreate ? (
              <NewThreadPending
                pending={pendingCreate}
                sidebarToggle=<PaneCollapsedControls />
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}

function BackToList() {
  const to = useInboxReturnPath();
  const label = returnPathLabel(to);
  return (
    <Link
      aria-keyshortcuts="Escape"
      aria-label={`Back to ${label}`}
      className="-ml-2 inline-flex size-8 items-center justify-center rounded-lg text-dashboard-text-muted transition-colors hover:bg-dashboard-fill-hover hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-dashboard-focus"
      title={`Back to ${label} (Esc)`}
      to={to}
    >
      <ArrowLeft aria-hidden="true" className="size-4" />
    </Link>
  );
}

const ESCAPE_OWNERS =
  "[data-dashboard-modal], [data-escape-owner], [role='dialog'], [role='menu']";

function PhoneNewButton(props: { onClick(): void }) {
  return (
    <button
      aria-label="New thread"
      className="absolute right-4 bottom-5 grid size-14 place-items-center rounded-md bg-dashboard-text-solid text-2xl text-dashboard-text-inverse focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
      onClick={props.onClick}
      type="button"
    >
      +
    </button>
  );
}

function NewThreadView(props: {
  composerRef: Ref<ThreadComposerHandle>;
  error?: string | undefined;
  onSubmit(
    message: string,
    idempotencyKey: string,
    visibility: "private" | "public",
    files?: File[],
  ): Promise<void>;
}) {
  const [visibility, setVisibility] = useState<"private" | "public">("public");
  const wide = useSidebarFits();

  return (
    <section
      aria-label="New thread"
      className="relative mx-auto grid w-full max-w-3xl gap-3"
    >
      <h2 className="m-0 text-center font-display text-2xl font-medium tracking-[-0.03em] text-dashboard-text md:text-3xl">
        What do you need?
      </h2>
      <ThreadComposer
        draftId="new"
        error={props.error}
        footerStart={
          <ToggleGroup
            aria-label="Thread visibility"
            className="inline-flex shrink-0 gap-0.5 rounded-lg border border-dashboard-border bg-dashboard-surface-panel p-0.5"
            onValueChange={([next]) => {
              if (next) setVisibility(next);
            }}
            value={[visibility]}
          >
            <ToggleGroupItem className="min-w-20 gap-1.5" value="public">
              <Globe2 aria-hidden="true" className="size-3" />
              Public
            </ToggleGroupItem>
            <ToggleGroupItem className="min-w-20 gap-1.5" value="private">
              <LockKeyhole aria-hidden="true" className="size-3" />
              Private
            </ToggleGroupItem>
          </ToggleGroup>
        }
        label="Start a thread"
        holdDraftUntilAccept
        ref={props.composerRef}
        submitLabel="Send"
        onSubmit={(message, idempotencyKey, files) =>
          props.onSubmit(message, idempotencyKey, visibility, files)
        }
      />
      {wide ? (
        <div className="absolute inset-x-0 top-full pt-8">
          <HomeSummary />
        </div>
      ) : null}
    </section>
  );
}
