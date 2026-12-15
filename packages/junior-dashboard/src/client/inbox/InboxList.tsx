import { useLocalStorage } from "@uidotdev/usehooks";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { InboxItemPayload } from "@sentry/junior/api/schema";

import { threadPath } from "../threads/threadRoutes";
import { useDocumentTitle } from "../documentTitle";
import { InlineError } from "../components/InlineError";
import { recordContentShown } from "../sentry";
import { MobileHeaderActionsPortal } from "../components/layout/DashboardChrome";
import { HeaderBar } from "../components/layout/HeaderBar";
import { PaneCollapsedControls } from "../components/layout/PaneNav";
import { Skeleton } from "../components/ui/skeleton";
import { MessageObjectsProvider } from "../display-text/DisplayText";
import { useMobileLayout } from "../layoutMedia";
import { cn } from "../styles";
import type { Thread } from "../types";
import { useInboxData, type ThreadRow, type InboxFeedPages } from "./inboxData";
import { InboxDoneView } from "./InboxDoneView";
import {
  DOCK_GUTTER,
  InboxFocusProvider,
  InboxPreviewGate,
  useCollapseOutside,
  useInboxFocus,
} from "./inboxFocus";
import { codeChangeHead } from "./codeChangeHead";
import { heldRows, rowPlaces, type RowPlaces } from "./heldRows";
import {
  askTypeOf,
  hasListFilters,
  inThreadState,
  ListFilters,
  listFiltersOf,
  withoutFilters,
} from "./inboxFilters";
import { useInboxListState, useLinkedInboxItems } from "./inboxListState";
import {
  INBOX_VIEW_LABELS,
  inboxViewPath,
  childOf,
  itemRowSubtitle,
  linkedRowOf,
  singleRow,
  sweepOf,
  timeGroups,
  viewRows,
  viewSections,
} from "./inboxModel";
import { InboxRow } from "./InboxRow";
import type { SnoozeEnd } from "./inboxSnoozes";
import { PageEnd, RetryRow } from "./PageEnd";
import {
  inboxCardActions,
  inboxStackActions,
  useInboxRowActs,
} from "./inboxRowActs";
import { holdRowCentered, useLeaveCard, useLeaveRow } from "./rowMotion";
import { useLeaveClosedElsewhere } from "./inboxClosedElsewhere";
import { InboxEmptyState, InboxSection, SweepControl } from "./InboxSection";
import { InboxStack, STACK_ROW_KEYS, stackRows } from "./InboxStack";
import { eventSnoozeOf } from "./snoozeChoices";
import { useInboxItemData, useInboxItemsData } from "./queries";
import { scrollPages } from "./inboxQueries";
import {
  type InboxBundle,
  itemNeedsViewer,
  itemOwnerPath,
  itemUpForGrabs,
} from "./inboxItemFormat";

const TODO_COLLAPSED_KEY = "junior:inbox:todo-collapsed";

function RowsLoading() {
  return (
    <div aria-busy="true" className="grid gap-1 pt-2" role="status">
      <span className="sr-only">Loading</span>
      {[0, 1, 2, 3, 4].map((row) => (
        <div className="grid gap-1.5 py-2" key={row}>
          <Skeleton className={cn("h-4", row % 2 ? "w-2/5" : "w-3/5")} />
          <Skeleton className="h-3 w-4/5 opacity-70" />
        </div>
      ))}
    </div>
  );
}

export function InboxList(props: { error?: string; phone?: boolean }) {
  const data = useInboxData();
  const ready = data.itemsLoaded && data.conversationsLoaded;
  const state = useInboxListState(ready);
  const { view } = state;
  useDocumentTitle(INBOX_VIEW_LABELS[view]);
  const { nowMs, readSnoozed, snoozes, sweeper, titleOf } = data;
  const conversationOf = (id: string | undefined) =>
    id === undefined ? undefined : data.conversationById.get(id);
  useEffect(readSnoozed, [readSnoozed]);
  const inboxShown = view === "inbox" && ready;
  useEffect(() => {
    if (inboxShown) recordContentShown("Inbox list shown");
  }, [inboxShown]);
  const done = useInboxItemsData({
    closed: true,
    enabled: data.signedIn && view === "done",
    forViewer: true,
  });
  const donePages = scrollPages(done.query);

  const [todoCollapsed, setTodoCollapsed] = useLocalStorage(
    TODO_COLLAPSED_KEY,
    false,
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleSection = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const [snoozeKey, setSnoozeKey] = useState<string>();
  const toggle = (key: string) => {
    setSnoozeKey(undefined);
    state.toggle(key);
  };
  const focus = useInboxFocus(state.scroller, state.expandedKey);
  const mobile = useMobileLayout();
  useCollapseOutside(mobile ? "" : state.expandedKey, () =>
    toggle(state.expandedKey),
  );
  const leave = useLeaveRow(
    state.scroller,
    state.expandedKey,
    state.setExpandedKey,
    !mobile,
  );
  const leaveCard = useLeaveCard(state.scroller, leave);
  const act = useInboxRowActs({
    holdLeaving: data.holdLeaving,
    leave,
    leaveCard,
    scroller: state.scroller,
    setExpandedKey: state.setExpandedKey,
  });

  const [params] = useSearchParams();
  const { conversationState, pinnedOnly, type } = listFiltersOf(
    params,
    view,
    data.signedIn,
  );
  const inboxRows =
    pinnedOnly || type !== "all"
      ? data.rowsOf(
          (item) =>
            (type === "all" || askTypeOf(item) === type) &&
            (!pinnedOnly || data.isPinned(item.rootThreadId)),
        )
      : { fyi: data.fyiRows, grabs: data.grabRows, todo: data.todoRows };
  const [held, setHeld] = useState<RowPlaces>();
  const latestStreamRows =
    view === "conversations"
      ? data.conversationRows.filter(
          (row) =>
            (!pinnedOnly || row.conversation?.pinnedAt) &&
            inThreadState(
              row.conversation,
              row.bundle?.needsYou ?? false,
              conversationState,
            ),
        )
      : [];
  const streamRows = heldRows(latestStreamRows, held);

  const navigate = useNavigate();
  const linkedId = params.get("item") ?? undefined;
  const snoozeLink = mobile && Boolean(params.get("snooze"));
  const [linkedItems, setLinkedItems] = useLinkedInboxItems();
  const linkedClosed = useInboxItemData(linkedItems.closed).data;
  const doneItems =
    linkedClosed && !done.items.some((item) => item.id === linkedClosed.id)
      ? [linkedClosed, ...done.items]
      : done.items;
  const {
    key: linkedRowKey,
    open: linkedOpen,
    rowItemId,
    snoozedKey,
  } = linkedRowOf(view, linkedId, {
    awake: data.awake,
    done: doneItems,
    foldedNotices: data.foldedNotices,
    grabs: data.grabRows,
    snoozed: data.snoozedRows,
    todo: data.todoRows,
  });
  const linkedSnoozed = rowItemId ? data.snoozes.hidesItem(rowItemId) : false;
  const linkedLoaded =
    view === "done" ? Boolean(done.query.data) : ready && !linkedRowKey;
  const linked = useInboxItemData(
    linkedId && !linkedRowKey && linkedLoaded ? linkedId : undefined,
  );
  const { includedExtra, includedId, includeItem } = data;
  const linkedGetsRow =
    !linked.data ||
    view !== "inbox" ||
    linked.data.kind === "notice" ||
    itemUpForGrabs(linked.data) ||
    itemNeedsViewer(linked.data) ||
    data.todoRows.some(
      (row) =>
        row.threadId === linked.data?.rootThreadId &&
        row.items.some(
          (item) =>
            !(includedExtra && item.id === includedId) && itemNeedsViewer(item),
        ),
    );
  const linkedStreamIndex =
    linkedOpen && linkedRowKey?.startsWith("conversation:")
      ? streamRows.findIndex((row) => row.threadId === linkedOpen.rootThreadId)
      : -1;
  const { expandedKey, listPath, loaded, scroller, setExpandedKey, showMore } =
    state;
  const releaseLinkedRow = useRef<() => void>(undefined);
  useEffect(() => () => releaseLinkedRow.current?.(), []);
  useEffect(() => {
    if (!linkedId) return;
    const current = new URLSearchParams(window.location.search).get("item");
    if (current !== linkedId) return;
    if (linkedRowKey) {
      if (linkedRowKey.startsWith("todo:") && todoCollapsed) {
        setTodoCollapsed(false);
        return;
      }
      if (linkedRowKey.startsWith("fyi:") && collapsed.has("fyi")) {
        setCollapsed((current) => {
          const next = new Set(current);
          next.delete("fyi");
          return next;
        });
        return;
      }
      if (!snoozeLink && expandedKey !== linkedRowKey) {
        setExpandedKey(linkedRowKey);
        return;
      }
      if (!ready) return;
      if (linkedStreamIndex >= loaded) {
        showMore();
        return;
      }
      const row = document.querySelector(
        `[data-inbox-row="${CSS.escape(linkedRowKey)}"]`,
      );
      if (!row || !scroller.current) return;
      releaseLinkedRow.current?.();
      releaseLinkedRow.current = holdRowCentered(scroller.current, row);
      void navigate(withoutFilters(listPath), { replace: true });
      return;
    }
    if (snoozedKey || linkedSnoozed) {
      if (view !== "snoozed") {
        void navigate(
          inboxViewPath("snoozed", { itemId: linkedId, snooze: snoozeLink }),
          {
            replace: true,
          },
        );
      } else if (data.snoozedRead.settled) {
        void navigate(listPath, { replace: true });
      }
      return;
    }
    if (!linkedLoaded) return;
    if (linked.error) {
      void navigate(listPath, { replace: true });
      return;
    }
    if (!linked.data) return;
    if (linked.data.status === "open") {
      if (linkedSnoozed === undefined) {
        if (data.snoozes.failed) void navigate(listPath, { replace: true });
        return;
      }
      if (linkedGetsRow && includedId !== linkedId) includeItem(linkedId);
      else void navigate(listPath, { replace: true });
    } else if (view === "done") {
      const closedId = linked.data.id;
      setLinkedItems((current) => ({ ...current, closed: closedId }));
    } else {
      void navigate(
        inboxViewPath("done", { itemId: linkedId, snooze: snoozeLink }),
        {
          replace: true,
        },
      );
    }
  }, [
    collapsed,
    expandedKey,
    includeItem,
    includedId,
    linked.data,
    linked.error,
    linkedGetsRow,
    linkedId,
    linkedLoaded,
    linkedRowKey,
    linkedSnoozed,
    data.snoozes.failed,
    data.snoozedRead.settled,
    linkedStreamIndex,
    listPath,
    loaded,
    navigate,
    ready,
    scroller,
    setExpandedKey,
    setLinkedItems,
    setTodoCollapsed,
    showMore,
    snoozeLink,
    snoozedKey,
    todoCollapsed,
    view,
  ]);

  const sweepControl = (rows: readonly InboxBundle[], scope: string) => (
    <SweepControl
      clear={sweepOf(rows).length}
      onSweep={() => sweeper.sweep(sweepOf(rows))}
      scope={scope}
    />
  );
  const cardActions = inboxCardActions({
    act,
    leave,
    leaveCard,
    setSnoozeKey,
    snoozeItem: (item, end) => void snoozes.snoozeItem(item, end),
    snoozeKey,
  });

  const rowItems = new Map<string, readonly InboxItemPayload[]>();
  const bundleRow = (
    row: InboxBundle,
    options: {
      conversation?: Thread;
      itemRow?: boolean;
      key?: string;
      passing?: ReadonlySet<string>;
      stacked?: boolean;
      subjectShown?: boolean;
      snoozed?: boolean;
      take?: string;
      todo?: boolean;
      time?: string;
    } = {},
  ) => {
    const key = options.key ?? row.key;
    rowItems.set(key, row.items);
    const title = titleOf(row.threadId) ?? row.newest.title;
    const acted = { items: row.items, key, passing: options.passing, title };
    const head = options.itemRow
      ? codeChangeHead(row.newest, conversationOf(row.threadId))
      : undefined;
    const expanded = state.expandedKey === key;
    const wake = row.items.find(
      (item) =>
        item.status === "open" &&
        (expanded || !snoozes.wakeOpened(item)) &&
        item.wake,
    )?.wake;
    const snooze = options.snoozed ? row.newest.snoozedByViewer : undefined;
    const snoozeRow = options.snoozed
      ? undefined
      : (end: SnoozeEnd) => {
          setSnoozeKey(undefined);
          leave(key, () => void snoozes.snooze(row, end));
        };
    return (
      <InboxRow
        bundle={row}
        cardActions={cardActions(acted, options)}
        itemActions={view !== "conversations"}
        conversation={
          options.stacked || options.itemRow
            ? undefined
            : (options.conversation ?? conversationOf(row.threadId))
        }
        threadId={row.threadId}
        expanded={expanded}
        foldedNotices={data.foldedNotices}
        itemHead={head}
        itemTitle={options.itemRow ? row.newest.title : undefined}
        itemSubtitle={
          options.itemRow
            ? itemRowSubtitle(
                options.subjectShown || head
                  ? { ...row.newest, subject: undefined }
                  : row.newest,
                options.stacked
                  ? row.newest.addedByLabel
                  : childOf(titleOf(row.threadId), row.newest),
              )
            : undefined
        }
        key={key}
        onItemAction={(item, body) => act(acted, [item], body)}
        eventSnooze={eventSnoozeOf(row.items, snoozeRow)}
        onSnooze={snoozeRow}
        onWake={
          options.snoozed
            ? () =>
                leave(
                  key,
                  () =>
                    void (options.stacked || options.itemRow
                      ? snoozes.wakeItem(row.newest)
                      : snoozes.wake(row)),
                )
            : undefined
        }
        onOpen={() => snoozes.openWoken(row.items)}
        onSnoozeMenu={(open) => setSnoozeKey(open ? key : undefined)}
        onToggle={() => {
          if (!expanded) snoozes.openWoken(row.items);
          toggle(key);
        }}
        rowKey={key}
        selected={false}
        showThreads={!options.itemRow}
        snooze={snooze}
        snoozeMenuOpen={snoozeKey === key}
        take={options.take}
        time={options.time ?? row.waitingSince}
        title={title}
        wake={wake}
      />
    );
  };
  const rowCount = (
    bundles: readonly InboxBundle[],
    keyOf: (id: string) => string,
    todo?: boolean,
  ) =>
    bundles.reduce(
      (sum, bundle) => sum + stackRows(bundle, keyOf, todo).length,
      0,
    );
  const stackRow = (
    row: InboxBundle,
    keyOf: (id: string) => string,
    options: {
      conversation?: Thread;
      snoozed?: boolean;
      take?: string;
      time?: string;
      todo?: boolean;
    } = {},
  ) => {
    const stackKey = keyOf(row.key);
    const rows = stackRows(row, keyOf, options.todo);
    if (rows.length === 1)
      return bundleRow(row, {
        ...options,
        itemRow: true,
        key: rows[0]!.key,
        passing: rows[0]!.passing,
      });
    const title = titleOf(row.threadId) ?? row.newest.title;
    return (
      <InboxStack
        conversation={conversationOf(row.threadId)}
        expandedKey={state.expandedKey}
        key={stackKey}
        keys={rows.map((stacked) => stacked.key)}
        stackKey={stackKey}
        {...inboxStackActions({
          act,
          expandedKey: state.expandedKey,
          items: row.items,
          keys: rows.map((stacked) => stacked.key),
          stackKey,
          title,
          snooze: (end) => {
            setSnoozeKey(undefined);
            leave(stackKey, () => void snoozes.snooze(row, end));
          },
          snoozed: options.snoozed,
        })}
        onOpen={() => snoozes.openWoken(row.items)}
        onSnoozeMenu={(open) => setSnoozeKey(open ? stackKey : undefined)}
        path={
          row.threadId ? threadPath(row.threadId) : itemOwnerPath(row.newest)
        }
        snoozeMenuOpen={snoozeKey === stackKey}
        title={title}
      >
        {rows.map(({ item, key, passing }) =>
          bundleRow(singleRow(item), {
            ...options,
            itemRow: true,
            key,
            passing,
            stacked: true,
            time: item.createdAt,
          }),
        )}
      </InboxStack>
    );
  };
  const conversationRow = (row: ThreadRow) => {
    const key = `conversation:${row.threadId}`;
    if (row.bundle)
      return bundleRow(row.bundle, {
        conversation: row.conversation,
        key,
        time: row.time,
      });
    return (
      <InboxRow
        conversation={row.conversation}
        threadId={row.threadId}
        expanded={state.expandedKey === key}
        key={key}
        onSnoozeMenu={() => undefined}
        onToggle={() => toggle(key)}
        rowKey={key}
        selected={false}
        showThreads
        snoozeMenuOpen={false}
        time={row.time}
        title={row.conversation?.displayTitle ?? "Thread"}
      />
    );
  };
  const hidden = Math.max(0, streamRows.length - state.loaded);
  const pages: InboxFeedPages[] =
    view === "inbox"
      ? [data.itemPages]
      : view === "conversations"
        ? pinnedOnly
          ? []
          : [data.feed]
        : view === "decisions"
          ? [data.itemPages]
          : view === "done"
            ? [donePages]
            : [];
  const todoMore = data.signedIn && data.itemPages.hasMore;
  const todoPaging = view === "inbox" && todoMore && !todoCollapsed;
  const failed =
    hidden > 0
      ? []
      : pages.filter(
          (source) =>
            source.failed && !(todoPaging && source === data.itemPages),
        );
  const more =
    hidden > 0 ||
    (failed.length === 0 && pages.some((source) => source.hasMore));
  const loadingMore = pages.some((source) => source.loadingMore);
  const progress = [
    view,
    state.loaded,
    streamRows.length,
    data.awake.length,
    doneItems.length,
    ...pages.map((source) => source.loadingMore),
  ].join();
  const listEnd = ready ? (
    <PageEnd
      failed={failed.length > 0}
      loading={hidden > 0 || loadingMore}
      more={more}
      onRetry={() => {
        for (const source of failed) source.retry();
      }}
      onShow={() => {
        if (hidden > 0) state.showMore();
        else for (const source of pages) source.loadMore();
      }}
      progress={progress}
    />
  ) : null;
  const todoEnd = (
    <PageEnd
      failed={data.itemPages.failed && todoMore}
      loading={data.itemPages.loadingMore}
      more={todoMore}
      onRetry={data.itemPages.retry}
      onShow={data.itemPages.loadMore}
      progress={[data.awake.length, data.itemPages.loadingMore].join()}
    />
  );

  const stream = () =>
    timeGroups(streamRows.slice(0, state.loaded), (row) => row.time, nowMs).map(
      (section) => (
        <InboxSection
          action={sweepControl(
            section.rows.flatMap((row) => (row.bundle ? [row.bundle] : [])),
            section.label,
          )}
          collapsed={collapsed.has(section.key)}
          count={section.rows.length}
          key={section.key}
          label={section.label}
          onToggle={() => toggleSection(section.key)}
        >
          {section.rows.map((row) => conversationRow(row))}
        </InboxSection>
      ),
    );

  let body;
  if (data.itemsError) {
    body = (
      <InlineError className="py-3">Could not load your asks.</InlineError>
    );
  } else if (!ready) {
    body = <RowsLoading />;
  } else if (pinnedOnly && data.pinned.length === 0) {
    body = (
      <InboxEmptyState label="Nothing pinned. Pin a thread from its row or its menu." />
    );
  } else if (view === "inbox") {
    const nothingLeft =
      !todoMore &&
      inboxRows.todo.length + inboxRows.grabs.length + inboxRows.fyi.length ===
        0;
    const todoCount = pinnedOnly
      ? rowCount(inboxRows.todo, STACK_ROW_KEYS.todo, true)
      : data.todoCounts[type];
    body = (
      <>
        {data.signedIn ? (
          <InboxSection
            action={sweepControl(inboxRows.todo, "To do")}
            badge={
              todoCount ? (
                <span className="text-xs font-medium tabular-nums text-dashboard-text-muted">
                  {todoCount}
                </span>
              ) : null
            }
            collapsed={todoCollapsed}
            footer={todoEnd}
            count={
              todoCount || rowCount(inboxRows.todo, STACK_ROW_KEYS.todo, true)
            }
            label="To do"
            onToggle={() => setTodoCollapsed(!todoCollapsed)}
          >
            {inboxRows.todo.map((row) =>
              stackRow(row, STACK_ROW_KEYS.todo, { todo: true }),
            )}
          </InboxSection>
        ) : null}
        <InboxSection
          collapsed={collapsed.has("grabs")}
          count={rowCount(inboxRows.grabs, STACK_ROW_KEYS.grabs)}
          label="Up for grabs"
          onToggle={() => toggleSection("grabs")}
        >
          {inboxRows.grabs.map((row) =>
            stackRow(row, STACK_ROW_KEYS.grabs, { take: "I'll take it" }),
          )}
        </InboxSection>
        <InboxSection
          action={sweepControl(inboxRows.fyi, "FYI")}
          collapsed={collapsed.has("fyi")}
          count={rowCount(inboxRows.fyi, STACK_ROW_KEYS.fyi)}
          label="FYI"
          onToggle={() => toggleSection("fyi")}
        >
          {inboxRows.fyi.map((row) => stackRow(row, STACK_ROW_KEYS.fyi, {}))}
        </InboxSection>
        {nothingLeft ? <InboxEmptyState label="Nothing left here" /> : null}
      </>
    );
  } else if (view === "conversations") {
    body =
      streamRows.length === 0 &&
      !(conversationState !== "all" && !pinnedOnly && data.feed.hasMore) ? (
        <InboxEmptyState
          label={
            conversationState === "all" && !pinnedOnly
              ? "No threads yet"
              : "No threads match these filters"
          }
        />
      ) : (
        stream()
      );
  } else if (view === "done") {
    body =
      done.query.isError && !done.query.data ? (
        <RetryRow
          loading={done.query.isFetching}
          onRetry={() => void done.query.refetch()}
        >
          Could not load Done.
        </RetryRow>
      ) : !done.query.data ? (
        <RowsLoading />
      ) : doneItems.length === 0 ? (
        <InboxEmptyState label="Nothing done yet" />
      ) : (
        <InboxDoneView
          collapsed={collapsed}
          expandedKey={state.expandedKey}
          items={doneItems}
          nowMs={nowMs}
          onToggle={toggle}
          onToggleSection={toggleSection}
          titleOf={titleOf}
        />
      );
  } else if (view === "snoozed") {
    const snoozedRetry = data.snoozedRead.failed ? (
      <RetryRow
        loading={data.snoozedRead.loading}
        onRetry={data.snoozedRead.retry}
      >
        Could not load your snoozed rows.
      </RetryRow>
    ) : null;
    body =
      data.snoozedRows.length > 0 ? (
        <>
          <ul className="m-0 grid gap-2 p-0 pt-1" data-dock-list="">
            {data.snoozedRows.map((row) =>
              stackRow(row, STACK_ROW_KEYS.snoozed, { snoozed: true }),
            )}
          </ul>
          {snoozedRetry}
        </>
      ) : (
        (snoozedRetry ??
        (data.snoozedRead.loaded ? (
          <InboxEmptyState label="Nothing snoozed" />
        ) : (
          <RowsLoading />
        )))
      );
  } else {
    const sections = viewSections(viewRows(data.awake, view), titleOf);
    body =
      sections.length === 0 ? (
        <InboxEmptyState label="Nothing left here" />
      ) : (
        sections.map((section) => (
          <InboxSection
            action={sweepControl(section.rows, section.label)}
            collapsed={collapsed.has(section.key)}
            count={section.rows.length}
            key={section.key}
            label={section.label}
            onToggle={() => toggleSection(section.key)}
          >
            {section.rows.map((row) => bundleRow(row, { itemRow: true }))}
          </InboxSection>
        ))
      );
  }

  useLeaveClosedElsewhere({
    closedElsewhere: data.closedElsewhere,
    expandedKey,
    holdLeaving: data.holdLeaving,
    holdOpenRow: data.holdOpenRow,
    leave,
    leaveCard,
    openItems: rowItems.get(expandedKey) ?? [],
    releaseHeld: data.releaseHeld,
  });

  const heading = view === "inbox" ? undefined : INBOX_VIEW_LABELS[view];
  const headerBar = Boolean(heading && !props.phone);
  const filters = hasListFilters(view, data.signedIn) ? (
    <ListFilters
      conversationState={conversationState}
      counts={data.todoCounts}
      pinnedOnly={pinnedOnly}
      search={params.toString()}
      signedIn={data.signedIn}
      type={type}
      view={view}
    />
  ) : null;
  const filterBar = props.phone || headerBar ? null : filters;
  return (
    <MessageObjectsProvider>
      <section
        aria-label={INBOX_VIEW_LABELS[view]}
        className="relative grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] bg-dashboard-bg"
      >
        {props.phone && filters ? (
          <MobileHeaderActionsPortal>
            <div className="flex items-center gap-1">{filters}</div>
          </MobileHeaderActionsPortal>
        ) : null}
        {headerBar ? (
          <HeaderBar actions={filters} title={heading} />
        ) : (
          <div className="absolute top-2 left-3 z-10 max-md:hidden">
            <PaneCollapsedControls />
          </div>
        )}
        <div
          className="thin-scrollbar min-h-0 overflow-y-auto overscroll-contain"
          data-inbox-scroll=""
          onScroll={(event) => {
            state.onScroll(event);
            focus.handlers.onScroll();
          }}
          ref={state.scroller}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") setHeld(rowPlaces(streamRows));
          }}
          onPointerLeave={() => {
            setHeld(undefined);
            focus.handlers.onPointerLeave();
          }}
          onPointerMove={focus.handlers.onPointerMove}
        >
          <div
            className={cn(
              "mx-auto w-full max-w-6xl pb-16",
              props.phone ? "px-2 pt-1" : "pt-3",
            )}
            style={props.phone ? undefined : { paddingInline: DOCK_GUTTER }}
          >
            {filterBar ? (
              <div className="flex items-center justify-end gap-2 pb-2">
                {filterBar}
              </div>
            ) : null}
            <InboxFocusProvider focus={focus.focus}>
              <InboxPreviewGate>{body}</InboxPreviewGate>
            </InboxFocusProvider>
            {data.itemsError ? null : listEnd}
            {props.error ? (
              <InlineError className="py-2">{props.error}</InlineError>
            ) : null}
          </div>
        </div>
      </section>
    </MessageObjectsProvider>
  );
}
