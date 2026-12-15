import { ChevronRight, Inbox } from "lucide-react";
import { useEffect, useRef } from "react";
import type { InboxItemPayload } from "@sentry/junior/api/schema";

import { LoadMorePagination } from "../../components/Pagination";
import { DetailsSection } from "../../threads/DetailsList";
import { cn } from "../../styles";
import { useMobileLayout } from "../../layoutMedia";
import { formatCompactAge } from "../../time";
import { InboxItemDialog, InboxItemSheet } from "../../inbox/InboxItemSheet";
import { AskKindIcon, askIcon } from "../../inbox/askKind";
import { inboxItemKind } from "../../inbox/inboxModel";
import { useDashboardCoreData } from "../../api";
import { useThreadChildAgents } from "../../threads/ThreadChildAgents";
import { useInboxItemsData } from "../../inbox/queries";
import { useClosedByViewerInboxItemIds } from "../../inbox/viewerItemActions";
import { inboxItemTitleText } from "../../inbox/inboxItemFormat";

export function useThreadNeedsYou(threadId: string) {
  const { items, query } = useInboxItemsData({
    threadId,
    forViewer: true,
    sort: "waiting",
  });
  const signedIn = Boolean(useDashboardCoreData().data?.me.user.email);
  const waiting = useInboxItemsData({
    enabled: signedIn,
    forViewer: true,
    sort: "waiting",
  }).items;
  const childIds = new Set(
    (useThreadChildAgents(threadId).data?.agents ?? []).map(
      (child) => child.threadId,
    ),
  );
  const closing = useClosedByViewerInboxItemIds();
  const ids = new Set(items.map((item) => item.id));
  const fromChildren = waiting.filter(
    (item) =>
      !ids.has(item.id) &&
      item.owner.kind === "conversation" &&
      item.owner.id !== threadId &&
      (item.rootThreadId === threadId ||
        childIds.has(item.owner.id) ||
        item.threadIds.some((id) => childIds.has(id))),
  );
  return {
    items: [...items, ...fromChildren].filter(
      (item) =>
        item.status === "open" &&
        !closing.has(item.id) &&
        !item.snoozedByViewer &&
        (item.canAct || item.canAnswer) &&
        inboxItemKind(item) !== "FYI",
    ),
    query,
  };
}

function needsYouLabel(kind: string): string {
  return kind === "Question" || kind === "Approval" ? `${kind} for you` : kind;
}

export function ThreadInboxItems(props: {
  all?: boolean;
  threadId: string;
  highlight: boolean;
  onShowAll?: () => void;
  openId: string | undefined;
  setOpenId(id: string | undefined): void;
}) {
  const { items, query } = useThreadNeedsYou(props.threadId);
  const { openId, setOpenId } = props;
  const sectionRef = useRef<HTMLDivElement>(null);
  const mobile = useMobileLayout();
  const only = items.length === 1 ? items[0]?.id : undefined;
  const shown = items.length > 0;
  useEffect(() => {
    if (!props.highlight || !shown) return;
    if (only) setOpenId(only);
    else sectionRef.current?.scrollIntoView({ block: "nearest" });
  }, [props.highlight, shown, only, setOpenId]);
  if (!shown) return null;
  const open = items.find((item) => item.id === openId);
  const close = () => setOpenId(undefined);
  const cards = items.map((item) => (
    <div className="py-0.5" key={item.id}>
      <NeedsYouCard
        child={item.owner.id === props.threadId ? undefined : item.addedByLabel}
        highlight={props.highlight && !only}
        item={item}
        onOpen={() => setOpenId(item.id)}
      />
    </div>
  ));
  return (
    <div className="min-w-0" ref={sectionRef}>
      {props.all ? (
        <section aria-label="Needs you" className="grid min-w-0">
          {cards}
          <LoadMorePagination
            hasMore={Boolean(query.hasNextPage)}
            loading={query.isFetchingNextPage}
            onLoadMore={() => void query.fetchNextPage()}
          />
        </section>
      ) : (
        <DetailsSection
          onShowAll={props.onShowAll}
          rows={cards}
          title="Needs you"
        />
      )}
      {open ? (
        mobile ? (
          <InboxItemSheet item={open} key={open.id} onClose={close} />
        ) : (
          <InboxItemDialog item={open} key={open.id} onClose={close} />
        )
      ) : null}
    </div>
  );
}

function NeedsYouCard(props: {
  child: string | undefined;
  highlight: boolean;
  item: InboxItemPayload;
  onOpen(): void;
}) {
  const { item } = props;
  const kind = inboxItemKind(item);
  return (
    <button
      className={cn(
        "group grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 rounded-md bg-dashboard-fill-soft px-2 py-2 text-left font-sans transition-colors hover:bg-dashboard-fill-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus motion-reduce:transition-none",
        props.highlight && "ring-2 ring-dashboard-focus/50",
      )}
      onClick={props.onOpen}
      type="button"
    >
      <span className="grid size-5 shrink-0 place-items-center text-dashboard-text-muted [&_svg]:size-4">
        {askIcon(kind) ? (
          <AskKindIcon kind={kind} />
        ) : (
          <Inbox aria-hidden="true" />
        )}
      </span>
      <span className="grid min-w-0 gap-1">
        <span className="min-w-0 break-words text-sm font-medium leading-5 text-dashboard-text">
          {inboxItemTitleText(item)}
        </span>
        <span className="text-xs leading-4 text-dashboard-text-muted">
          {needsYouLabel(kind)} · {props.child ? `${props.child} · ` : null}
          {formatCompactAge(item.createdAt)}
        </span>
      </span>
      <span className="grid size-5 place-items-center text-dashboard-text-muted">
        <ChevronRight aria-hidden="true" className="size-4" />
      </span>
    </button>
  );
}
