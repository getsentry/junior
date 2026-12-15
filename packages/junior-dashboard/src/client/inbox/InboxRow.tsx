import { AlarmClockOff, Archive, ArchiveRestore, Pin } from "lucide-react";
import { useMemo, useState, type ReactNode, type RefCallback } from "react";
import { Link } from "react-router";
import type {
  InboxItemActionBody,
  InboxItemPayload,
  InboxSnoozeWake,
  InboxViewerSnooze,
} from "@sentry/junior/api/schema";

import { ToggleSheet } from "../components/BottomSheet";
import { Button } from "../components/ui/button";
import {
  browserMenuOnLinks,
  ContextMenu,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import { PrivateThreadIcon } from "../threads/PrivateThreadIcon";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../threads/StatusIndicator";
import { ThreadCast, useThreadDensity } from "../threads/threadDensity";
import { ChangeSize } from "../components/ChangeSize";
import { FittingIcons } from "../threads/ThreadMeta";
import { usePrefetchThread } from "../threads/threadPrefetch";
import { useThreadActionToasts } from "../threads/threadActionToasts";
import { threadPath } from "../threads/threadRoutes";
import {
  ThreadSidebarChildRow,
  ThreadSidebarChildToggle,
  ThreadSidebarChildrenOmitted,
} from "../threads/ThreadSidebarChildRow";
import { sidebarThreads } from "../threads/sidebarThreads";
import { useInboxRowActions } from "../threads/useInboxRowActions";
import { NearScreenObjects, useNearScreen } from "../display-text/DisplayText";
import { useMobileLayout } from "../layoutMedia";
import { cn, dashboardSurfaceRadiusClass } from "../styles";
import type { Thread } from "../types";
import { AskKindIcon } from "./askKind";
import type { CodeChangeHead } from "./codeChangeHead";
import {
  CodeChangeOpenButton,
  CodeChangeOpenLink,
  CodeChangeSubtitle,
  CodeChangeTitle,
} from "./CodeChangeTitle";
import { useCodeChangeCard } from "./InboxItemSubjectPreview";
import { useItemFollowsSubjectState } from "./queries";
import { inboxItemKind } from "./inboxModel";
import { itemKindActions } from "./InboxItemActions";
import {
  INBOX_ROW_META_CLASS,
  inboxCardClass,
  inboxHeadGridClass,
} from "./inboxRowStyles";
import { openOnClick, useOpenPath } from "./rowClick";
import { useAnimatedHeight } from "./rowMotion";
import { RowSummary, rowSummary } from "./InboxRowSummary";
import { InboxRowCard } from "./InboxRowCard";
import { askPills, Pill, type AskPill } from "./inboxAsks";
import { InboxFiles } from "./InboxFiles";
import { InboxImageStrip, type ImageWork } from "./InboxImageStrip";
import {
  InboxLinkCards,
  InboxLinkedWork,
  InboxLinkedWorkChips,
  isCard,
  LINKED_WORK_LIMIT,
  linkedWorkObjects,
  mainRepo,
  OPEN_LINKED_WORK_LIMIT,
  rankLinkedWork,
} from "./InboxLinkedWork";
import { isImageMedia } from "./useThreadImages";
import {
  RowActionButton,
  RowOpenLink,
  RowQuickActions,
  type InboxCardActions,
} from "./RowHoverActions";
import { ButtonLabel, LOOK_CLASSES, type ButtonLook } from "./RowDismissButton";
import { ExpandedPin } from "./ExpandedPin";
import {
  ReplyNoticeLink,
  RowOwnerLink,
  type RowOpenTarget,
} from "./RowOwnerLink";
import { RowSnoozeButton } from "./RowSnoozeDismiss";
import type { EventSnooze } from "./snoozeChoices";
import { snoozeText, wakeReasonText } from "./snoozeSentences";
import type { InboxBundle } from "./inboxItemFormat";
import { formatCompactAge } from "../time";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { SpaceChip } from "../spaces/SpaceChip";
import { canPinThread } from "../threads/threadMenuItems";
import {
  itemThreadId,
  itemOwnerLinkLabel,
  itemThreadHidden,
  itemOwnerPath,
} from "./inboxItemFormat";

const NO_ANNOTATIONS: NonNullable<Thread["sidebarAnnotations"]> = [];
const NO_NOTICES: readonly InboxItemPayload[] = [];

function rowOpenTarget(props: InboxRowProps): RowOpenTarget {
  const newest = props.bundle?.newest;
  const id = props.threadId;
  if (newest && (props.itemTitle !== undefined || id === undefined))
    return {
      automation: newest.owner.kind === "automation",
      label: itemOwnerLinkLabel(newest),
      onClick: props.onOpen,
      path: itemOwnerPath(newest, { askItemId: newest.id }),
    };
  return {
    automation: false,
    label: "Open thread",
    onClick: props.onOpen,
    path: threadPath(id!, {
      askItemId: newest && itemThreadId(newest) === id ? newest.id : undefined,
    }),
  };
}

type InboxRowProps = {
  bundle?: InboxBundle;
  cardActions?(item: InboxItemPayload): InboxCardActions;
  itemActions?: boolean;
  conversation?: Thread;
  threadId: string | undefined;
  expanded: boolean;
  foldedNotices?: ReadonlyMap<string, readonly InboxItemPayload[]>;
  itemTitle?: string;
  itemSubtitle?: string;
  itemHead?: CodeChangeHead | undefined;
  onItemAction?(
    item: InboxItemPayload,
    body: InboxItemActionBody,
  ): Promise<void>;
  onRowAction?(): void;
  onSnooze?(untilMs: number): void;
  eventSnooze?: EventSnooze | undefined;
  onSnoozeMenu(open: boolean): void;
  onToggle(): void;
  onWake?(): void;
  onOpen?(): void;
  rowKey: string;
  selected: boolean;
  showThreads?: boolean;
  actionsBelow?: boolean;
  snoozeMenuOpen: boolean;
  snooze?: InboxViewerSnooze | undefined;
  take?: string;
  time: string;
  title: string;
  wake?: InboxSnoozeWake | undefined;
};

export function InboxRow(rowProps: InboxRowProps) {
  const mobile = useMobileLayout();
  const props = mobile ? { ...rowProps, expanded: false } : rowProps;
  const sheetOpen = mobile ? rowProps.expanded : undefined;
  const card = useNearScreen<HTMLLIElement>();
  useAnimatedHeight(card.element, String(props.expanded));
  const open = props.bundle?.items.filter((item) => item.status === "open");
  const quickActions =
    props.itemActions && open?.length === 1 && props.cardActions ? (
      <RowQuickActions
        actions={props.cardActions(open[0]!)}
        expanded={rowProps.expanded}
        main={
          props.itemHead ? (
            <CodeChangeOpenLink head={props.itemHead} />
          ) : undefined
        }
        onExpand={props.onToggle}
      />
    ) : undefined;
  return (
    <NearScreenObjects near={card.near}>
      {props.conversation ? (
        <ThreadInboxRow
          {...props}
          cardRef={card.ref}
          conversation={props.conversation}
          quickActions={quickActions}
          sheetOpen={sheetOpen}
        />
      ) : (
        <li
          className={cn(inboxCardClass(props.expanded), "group")}
          data-expanded={props.expanded || undefined}
          data-inbox-row={props.rowKey}
          ref={card.ref}
        >
          <InboxRowBody
            {...props}
            hoverActions={quickActions}
            sheetOpen={sheetOpen}
          />
        </li>
      )}
    </NearScreenObjects>
  );
}

function rowRegionId(rowKey: string): string {
  return `inbox-row-${rowKey}`;
}

function ThreadInboxRow(
  props: InboxRowProps & {
    cardRef: RefCallback<HTMLLIElement>;
    conversation: Thread;
    quickActions?: ReactNode;
    sheetOpen: boolean | undefined;
  },
) {
  const { conversation } = props;
  const actions = useInboxRowActions(conversation, {
    onRowAction: props.onRowAction,
    selected: props.selected,
  });
  const { showArchiveError, showArchived } = useThreadActionToasts();
  const prefetch = usePrefetchThread(conversation.id);
  const [threadsExpanded, setThreadsExpanded] = useState(false);
  const threads = props.showThreads
    ? sidebarThreads(conversation, { expanded: threadsExpanded })
    : undefined;
  const participant = conversation.isParticipant;
  const hasThreads = Boolean(threads && threads.threads.length > 0);
  const actionsBelow = props.expanded && hasThreads;
  const toggle =
    threads?.collapsible && (threadsExpanded || threads.hiddenCount > 0);
  const hoverActions = props.quickActions ?? (
    <>
      {participant ? (
        <RowActionButton
          disabled={actions.pending.archive}
          icon={
            actions.archived ? (
              <ArchiveRestore aria-hidden="true" size={14} />
            ) : (
              <Archive aria-hidden="true" size={14} />
            )
          }
          label={`${actions.archived ? "Restore" : "Archive"} ${actions.title}`}
          onClick={actions.toggleArchive}
          tooltip={actions.archived ? "Restore" : "Archive"}
        />
      ) : null}
      {participant && !actions.archived && canPinThread(conversation) ? (
        <RowActionButton
          disabled={actions.pending.pin}
          icon={
            <Pin
              aria-hidden="true"
              fill={actions.pinned ? "currentColor" : "none"}
              size={14}
            />
          }
          label={`${actions.pinned ? "Unpin" : "Pin"} ${actions.title}`}
          onClick={() => actions.setPinned(!actions.pinned)}
          pressed={actions.pinned}
          tooltip={actions.pinned ? "Unpin" : "Pin"}
        />
      ) : null}
      <RowOpenLink {...rowOpenTarget(props)} />
    </>
  );
  return (
    <li
      className={inboxCardClass(props.expanded)}
      data-expanded={props.expanded || undefined}
      data-inbox-row={props.rowKey}
      ref={props.cardRef}
    >
      <ContextMenu
        disabled={props.expanded}
        onOpenChange={actions.onMenuOpenChange}
      >
        <ContextMenuTrigger
          {...prefetch}
          {...browserMenuOnLinks}
          className={cn(
            "group relative min-w-0",
            dashboardSurfaceRadiusClass,
            props.expanded && "select-text",
          )}
        >
          <InboxRowBody
            {...props}
            actionsBelow={actionsBelow}
            hoverActions={hoverActions}
            sheetOpen={props.sheetOpen}
            threadsShown={hasThreads}
            titleMenu={actions}
          />
        </ContextMenuTrigger>
        {actions.menu}
      </ContextMenu>
      {actions.dialogs}
      {threads && threads.threads.length > 0 ? (
        <div className="grid gap-0.5 px-1 pb-2">
          {threads.threads.map((thread) => (
            <ThreadSidebarChildRow
              conversation={thread.conversation}
              depth={thread.depth}
              key={thread.conversation.id}
              onArchiveError={showArchiveError}
              onArchived={showArchived}
              onRowAction={props.onRowAction}
              selected={props.selected}
            />
          ))}
          {threads.omittedCount > 0 ? (
            <ThreadSidebarChildrenOmitted count={threads.omittedCount} />
          ) : null}
          {toggle || actionsBelow ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {toggle ? (
                <ThreadSidebarChildToggle
                  expanded={threadsExpanded}
                  hiddenCount={threads.hiddenCount}
                  onToggle={() => setThreadsExpanded(!threadsExpanded)}
                />
              ) : null}
              {actionsBelow ? (
                <div className="ml-auto pr-2" id={rowRegionId(props.rowKey)}>
                  {rowActions(props)}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

type TitleMenu = Pick<
  ReturnType<typeof useInboxRowActions>,
  "menu" | "onMenuOpenChange"
>;

function RowTitle(props: {
  children: ReactNode;
  expanded: boolean;
  menu?: TitleMenu | undefined;
}) {
  const className = "flex min-w-0 items-center gap-1.5";
  if (!props.menu) return <span className={className}>{props.children}</span>;
  return (
    <ContextMenu
      disabled={!props.expanded}
      onOpenChange={props.menu.onMenuOpenChange}
    >
      <ContextMenuTrigger className={className} render={<span />}>
        {props.children}
      </ContextMenuTrigger>
      {props.menu.menu}
    </ContextMenu>
  );
}

function InboxRowBody(
  props: InboxRowProps & {
    hoverActions?: ReactNode;
    sheetOpen: boolean | undefined;
    threadsShown?: boolean;
    titleMenu?: TitleMenu;
  },
) {
  const { bundle, conversation } = props;
  const opens = !props.itemTitle;
  const { path } = rowOpenTarget(props);
  const openPath = useOpenPath(path);
  const openConversation = (event: MouseEvent) => {
    props.onOpen?.();
    openPath(event);
  };
  const [density] = useThreadDensity();
  const comfortable = density === "comfortable";
  const openItems =
    bundle?.items.filter((item) => item.status === "open") ?? [];
  const rowItem = props.itemTitle ? bundle?.newest : undefined;
  const codeChange = useCodeChangeCard(rowItem?.subject);
  const itemSize =
    codeChange?.facts?.type === "code_change" ? codeChange.facts : undefined;
  useItemFollowsSubjectState(rowItem?.id, codeChange?.status);
  const annotations = conversation?.sidebarAnnotations ?? NO_ANNOTATIONS;
  const asks = props.itemTitle ? [] : askPills(openItems, annotations);
  const subjects = new Set(
    openItems.flatMap((item) => item.subject?.url ?? item.subject?.id ?? []),
  );
  const ranked = rankLinkedWork(annotations, subjects);
  const imageWork: ImageWork[] = comfortable
    ? ranked.flatMap((annotation) =>
        isCard(annotation) && annotation.imageUrl
          ? [{ ...annotation, imageUrl: annotation.imageUrl }]
          : [],
      )
    : [];
  const imageUrls = new Set(imageWork.map((work) => work.url));
  const imageAsks = new Map<string, AskPill>();
  for (const pill of asks) {
    if (pill.url && imageUrls.has(pill.url)) imageAsks.set(pill.url, pill);
  }
  const pills = asks.filter((pill) => !imageAsks.has(pill.url ?? ""));
  const named = new Set([
    ...pills.flatMap((pill) => pill.url ?? []),
    ...imageUrls,
  ]);
  const work = ranked.filter((annotation) => !named.has(annotation.url ?? ""));
  const main = mainRepo(annotations);
  const waiting = bundle?.needsYou ?? false;
  const summary = props.itemTitle ? undefined : rowSummary(conversation);
  const objects = useMemo(() => linkedWorkObjects(annotations), [annotations]);
  const limit = props.expanded ? OPEN_LINKED_WORK_LIMIT : LINKED_WORK_LIMIT;
  const media = conversation?.media ?? [];
  const files = media.filter((file) => !isImageMedia(file));
  const links = (conversation?.links ?? []).slice(
    0,
    Math.max(0, limit - work.length),
  );
  const images = imageWork.length > 0 || media.some(isImageMedia);
  const regionId = rowRegionId(props.rowKey);
  const wake = props.expanded && !props.itemTitle ? undefined : props.wake;
  const statusLine = wake
    ? wakeReasonText(wake)
    : props.snooze
      ? snoozeText(props.snooze)
      : undefined;
  const lineClass = props.expanded ? "min-w-0 break-words" : fadeOverflowClass;
  const inlineActions = Boolean(props.itemTitle) && openItems.length === 1;
  const replyNotice = inlineActions && openItems[0]?.subject.kind === "reply";
  const asksShown =
    (props.expanded || props.sheetOpen !== undefined) &&
    (openItems.length > 0 || !props.actionsBelow);
  const controls = props.actionsBelow
    ? `${asksShown ? `${regionId}-asks ` : ""}${regionId}`
    : regionId;
  const state = conversation ? statusIndicatorState(conversation) : undefined;
  const cards =
    comfortable &&
    (images || work.length > 0 || files.length > 0 || links.length > 0);
  const hasChips = pills.length > 0 || (!cards && work.length > 0);
  const space = conversation?.space;
  const cast =
    comfortable && conversation ? (
      <ThreadCast agents={!props.threadsShown} conversation={conversation} />
    ) : null;
  const rowClick = openOnClick(
    openConversation,
    opens ? undefined : props.onToggle,
  );
  const asksRegion = asksShown ? (
    <div
      aria-label={`${props.title}: asks`}
      className={cn(
        "grid min-w-0 gap-3",
        props.sheetOpen !== undefined
          ? "p-4"
          : inlineActions
            ? "pr-4 pb-4 pl-8"
            : "border-t border-dashboard-border px-3 pt-3 pb-3",
      )}
      data-inbox-sheet={
        props.sheetOpen === undefined ? undefined : props.rowKey
      }
      data-sheet-open={props.sheetOpen || undefined}
      id={props.actionsBelow ? `${regionId}-asks` : regionId}
      role="region"
    >
      {openItems.map((item) => (
        <InboxRowCard
          actions={props.cardActions?.(item)}
          headTitled={Boolean(props.itemTitle)}
          item={item}
          key={item.id}
          notices={props.foldedNotices?.get(item.id) ?? NO_NOTICES}
          onAction={props.onItemAction}
          primaryAction={
            props.itemHead ? (
              <CodeChangeOpenButton
                head={props.itemHead}
                secondary={itemKindActions(item).length > 0}
              />
            ) : replyNotice ? (
              <ReplyNoticeLink item={item} open={rowOpenTarget(props)} />
            ) : undefined
          }
          rowActions={
            inlineActions
              ? rowActions(props, { inline: true, owner: !replyNotice })
              : undefined
          }
          take={props.take}
          wake={item.wake}
        />
      ))}
      {props.actionsBelow || inlineActions ? null : rowActions(props)}
    </div>
  ) : null;
  return (
    <>
      <div
        className={cn(
          "relative",
          dashboardSurfaceRadiusClass,
          props.selected && "bg-dashboard-fill-soft",
          props.expanded && "rounded-b-none",
        )}
      >
        {props.selected ? (
          <span
            aria-hidden="true"
            className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-dashboard-accent"
          />
        ) : null}
        <div
          className={cn(inboxHeadGridClass(), "cursor-pointer", "pb-3")}
          {...rowClick}
        >
          <span
            aria-label={
              waiting
                ? "Waiting on you"
                : openItems.length > 0
                  ? "Waiting on others"
                  : undefined
            }
            className={cn(
              "col-start-1 row-start-1 mt-[0.4375rem] size-2 justify-self-center rounded-full",
              waiting
                ? "bg-dashboard-text"
                : openItems.length > 0
                  ? "border border-dashboard-text-faint"
                  : "",
            )}
            data-inbox-slot="dot"
            role={waiting || openItems.length > 0 ? "img" : undefined}
          />
          <span
            className="col-span-2 col-start-2 row-start-1 grid min-w-0 grid-cols-subgrid gap-y-1"
            data-inbox-slot="title"
          >
            <RowTitle expanded={props.expanded} menu={props.titleMenu}>
              <Link
                aria-controls={opens ? undefined : controls}
                aria-current={props.selected ? "page" : undefined}
                aria-expanded={opens ? undefined : props.expanded}
                className={cn(
                  "grid min-w-0 flex-1 gap-1 rounded-md font-sans text-inherit no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus",
                  "[-webkit-touch-callout:none]",
                )}
                data-inbox-head=""
                data-row-menu=""
                onAuxClick={(event) => {
                  if (event.button === 1) props.onOpen?.();
                }}
                onClick={(event) => {
                  if (
                    opens ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    props.onOpen?.();
                    return;
                  }
                  event.preventDefault();
                  props.onToggle();
                }}
                to={path}
              >
                {props.itemHead && bundle ? (
                  <>
                    <CodeChangeTitle
                      expanded={props.expanded}
                      head={props.itemHead}
                    />
                    <CodeChangeSubtitle
                      expanded={props.expanded}
                      head={props.itemHead}
                      size={itemSize}
                      subtitle={props.itemSubtitle}
                    />
                  </>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5 font-display text-base font-medium leading-snug text-dashboard-text">
                    {props.itemTitle && bundle ? (
                      <AskKindIcon kind={inboxItemKind(bundle.newest)} />
                    ) : null}
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className={lineClass} ref={fadeWhenOverflowing}>
                        {props.itemTitle ?? props.title}
                      </span>
                      <ChangeSize size={itemSize} />
                    </span>
                  </span>
                )}
                {props.itemTitle && props.itemSubtitle && !props.itemHead ? (
                  <span
                    className={cn(
                      lineClass,
                      "text-xs text-dashboard-text-muted",
                    )}
                    ref={fadeWhenOverflowing}
                  >
                    {props.itemSubtitle}
                  </span>
                ) : null}
              </Link>
            </RowTitle>
            {statusLine ? (
              <span
                className={cn(
                  lineClass,
                  "col-span-2 text-xs text-dashboard-text-muted",
                )}
                data-inbox-slot={wake ? "wake" : "snooze"}
                ref={fadeWhenOverflowing}
              >
                {statusLine}
              </span>
            ) : null}
            {space || cast || hasChips ? (
              <span className="col-span-2 flex min-w-0 items-center gap-2">
                {space ? (
                  <SpaceChip className="shrink-0" space={space} />
                ) : null}
                {cast}
                {pills.length > 0 ? (
                  <span className="flex min-w-0 max-w-full items-center gap-1">
                    <FittingIcons
                      className="-m-0.5 h-6 min-w-0 gap-x-1 p-0.5"
                      icons={pills.map((pill) => (
                        <button
                          aria-controls={controls}
                          aria-expanded={props.expanded}
                          aria-label={pill.name}
                          className="flex min-w-0 max-w-full cursor-pointer rounded-full border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-dashboard-focus"
                          key={pill.key}
                          onClick={props.onToggle}
                          title={pill.name}
                          type="button"
                        >
                          <Pill pill={pill} />
                        </button>
                      ))}
                      overflow={(count) => (
                        <span
                          className="shrink-0 text-xs text-dashboard-text-faint"
                          data-pill-overflow=""
                        >
                          +{count}
                        </span>
                      )}
                    />
                  </span>
                ) : null}
                {cards ? null : <InboxLinkedWorkChips annotations={work} />}
              </span>
            ) : null}
          </span>
          {summary ? (
            <div
              className="col-span-2 col-start-2 row-start-2 min-w-0"
              data-inbox-slot="summary"
            >
              <RowSummary
                comfortable={comfortable}
                threadId={props.threadId}
                expanded={props.expanded}
                objects={objects}
                summary={summary}
              />
            </div>
          ) : null}
          <span className={INBOX_ROW_META_CLASS} data-inbox-slot="meta">
            {props.hoverActions ? (
              <span
                className={cn(
                  "-my-1 flex gap-0.5 transition",
                  !props.expanded && "max-sm:hidden pointer-coarse:hidden",
                  !props.expanded &&
                    "sm:pointer-fine:pointer-events-none sm:pointer-fine:opacity-0 sm:pointer-fine:group-focus-within:pointer-events-auto sm:pointer-fine:group-focus-within:opacity-100 sm:pointer-fine:group-hover:pointer-events-auto sm:pointer-fine:group-hover:opacity-100",
                )}
              >
                {props.hoverActions}
              </span>
            ) : null}
            <span className="flex items-center gap-1">
              {conversation?.visibility === "private" ? (
                <PrivateThreadIcon />
              ) : null}
              <StatusIndicator state={state} />
              {state === "working" ? null : formatCompactAge(props.time)}
            </span>
          </span>
        </div>
        {cards ? (
          <div
            className="grid min-w-0 cursor-pointer gap-3 pr-4 pb-3 pl-8"
            {...rowClick}
          >
            {images && props.threadId ? (
              <InboxImageStrip
                askToggle={{
                  controls,
                  expanded: props.expanded,
                  onToggle: props.onToggle,
                }}
                asks={imageAsks}
                threadId={props.threadId}
                main={main}
                media={media}
                work={imageWork}
              />
            ) : null}
            {work.length > 0 ? (
              <InboxLinkedWork annotations={work} limit={limit} main={main} />
            ) : null}
            {links.length > 0 ? (
              <InboxLinkCards links={links} main={main} />
            ) : null}
            {files.length > 0 && props.threadId ? (
              <InboxFiles threadId={props.threadId} files={files} />
            ) : null}
          </div>
        ) : null}
      </div>
      {props.sheetOpen === undefined ? (
        asksRegion
      ) : (
        <ToggleSheet
          label={props.itemTitle ?? props.title}
          onDismiss={props.onToggle}
          open={props.sheetOpen}
          size="content"
        >
          {asksRegion}
        </ToggleSheet>
      )}
    </>
  );
}

function rowActions(
  props: InboxRowProps,
  { inline = false, owner = true }: { inline?: boolean; owner?: boolean } = {},
) {
  return (
    <ExpandedActions
      conversation={props.conversation}
      inline={inline}
      look={inline && props.itemHead ? "tall" : undefined}
      {...((props.bundle?.items.length ?? 0) > 1
        ? { eventSnooze: props.eventSnooze, onSnooze: props.onSnooze }
        : undefined)}
      onSnoozeMenu={props.onSnoozeMenu}
      onWake={props.onWake}
      open={
        owner && !(props.bundle && itemThreadHidden(props.bundle.newest))
          ? rowOpenTarget(props)
          : undefined
      }
      snoozeMenuOpen={props.snoozeMenuOpen}
    />
  );
}

function ExpandedActions(props: {
  conversation?: Thread;
  inline: boolean;
  eventSnooze?: EventSnooze | undefined;
  look?: ButtonLook | undefined;
  open: RowOpenTarget | undefined;
  onSnooze?(untilMs: number): void;
  onSnoozeMenu(open: boolean): void;
  onWake?(): void;
  snoozeMenuOpen: boolean;
}) {
  const actions = (
    <>
      {props.onSnooze ? (
        <RowSnoozeButton
          eventSnooze={props.eventSnooze}
          label="Snooze all"
          onOpenChange={props.onSnoozeMenu}
          onSnooze={props.onSnooze}
          open={props.snoozeMenuOpen}
        />
      ) : null}
      {props.onWake ? (
        <Button
          className={props.look && LOOK_CLASSES[props.look]}
          onClick={props.onWake}
          variant="ghost"
        >
          <AlarmClockOff aria-hidden="true" size={15} />
          <ButtonLabel look={props.look}>Wake</ButtonLabel>
        </Button>
      ) : null}
      {props.conversation?.isParticipant && canPinThread(props.conversation) ? (
        <ExpandedPin conversation={props.conversation} look={props.look} />
      ) : null}
      {props.open ? <RowOwnerLink look={props.look} open={props.open} /> : null}
    </>
  );
  if (props.inline) return actions;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      {actions}
    </div>
  );
}
