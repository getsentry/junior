import { Ellipsis, Pin, PinOff, Zap } from "lucide-react";
import { useCallback, useId } from "react";
import { Link } from "react-router";

import {
  browserMenuOnLinks,
  ContextMenu,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { useThreadActionToasts } from "../threads/threadActionToasts";
import { usePrefetchThread } from "../threads/threadPrefetch";
import { threadPath } from "../threads/threadRoutes";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../threads/StatusIndicator";
import {
  PinnedThreadOrder,
  usePinnedRowDrag,
} from "../threads/PinnedThreadOrder";
import {
  ROW_ACTION_BUTTON_CLASS,
  ROW_ACTIONS_REVEAL_CLASS,
} from "../threads/sidebarRowActions";
import { useInboxRowActions } from "../threads/useInboxRowActions";
import { useReorderPinnedThreads } from "../threads/useReorderPinnedThreads";
import { SlackMark } from "../threads/SlackMark";
import { cn, dashboardCountClass } from "../styles";
import type { Thread } from "../types";
import { useInboxData } from "./inboxData";
import { useInboxReturnHere, useInFlightExpanded } from "./inboxListState";
import { inboxViewPath } from "./inboxModel";
import {
  paneEntryClass,
  PaneDestinations,
  paneSectionHeadingClass,
} from "./PaneDestinations";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { SpacesNav } from "../spaces/SpacesNav";

function OriginMark(props: { conversation: Thread }) {
  const className = "size-4 text-dashboard-text-faint";
  if (props.conversation.kind === "automation")
    return (
      <Zap aria-label="Automation" className={className} strokeWidth={1.9} />
    );
  if (props.conversation.surface === "slack")
    return <SlackMark className={cn(className, "p-px")} />;
  return <span aria-hidden="true" className="size-4" />;
}

function InFlightRow(props: {
  conversation: Thread;
  phone?: boolean;
  selected: boolean;
}) {
  const { conversation } = props;
  const pinned = Boolean(conversation.pinnedAt);
  const drag = usePinnedRowDrag(conversation.id);
  const actions = useInboxRowActions(conversation, {
    move: drag?.move,
    selected: props.selected,
  });
  const prefetch = usePrefetchThread(conversation.id);
  return (
    <ContextMenu onOpenChange={actions.onMenuOpenChange}>
      <ContextMenuTrigger
        {...prefetch}
        {...browserMenuOnLinks}
        className={cn(
          "group relative list-none",
          drag?.dragging && "opacity-40",
        )}
        onKeyDown={drag?.onKeyDown}
        ref={drag?.setNodeRef}
        render={<li />}
        {...drag?.listeners}
      >
        <Link
          aria-current={props.selected ? "page" : undefined}
          aria-keyshortcuts={drag ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
          className={cn(
            paneEntryClass(props.selected ? "page" : undefined, props.phone),
            "max-sm:pr-10",
            !props.selected &&
              "group-hover:bg-dashboard-fill-hover group-data-popup-open:bg-dashboard-fill-hover group-has-data-popup-open:bg-dashboard-fill-hover",
            "[-webkit-touch-callout:none]",
          )}
          data-row-menu=""
          draggable={drag ? false : undefined}
          to={threadPath(conversation.id)}
        >
          {pinned ? (
            <span aria-hidden="true" className="size-4" />
          ) : (
            <OriginMark conversation={conversation} />
          )}
          <span
            className={cn(fadeOverflowClass, "text-dashboard-text")}
            ref={fadeWhenOverflowing}
          >
            {conversation.displayTitle}
          </span>
          <StatusIndicator
            className="sm:group-focus-within:invisible sm:group-hover:invisible sm:group-has-data-popup-open:invisible"
            state={statusIndicatorState(conversation)}
          />
        </Link>
        {pinned ? (
          <UnpinButton
            disabled={actions.pending.pin}
            onUnpin={() => actions.setPinned(false)}
            title={actions.title}
          />
        ) : null}
        <DropdownMenu modal={false} onOpenChange={actions.onMenuOpenChange}>
          <DropdownMenuTrigger
            render={
              <button
                aria-label={`Open menu for ${actions.title}`}
                className={cn(
                  ROW_ACTION_BUTTON_CLASS,
                  ROW_ACTIONS_REVEAL_CLASS,
                  "absolute top-1/2 right-1 -translate-y-1/2 border-0 bg-transparent p-0",
                  "sm:data-popup-open:pointer-events-auto sm:data-popup-open:opacity-100",
                )}
                type="button"
              >
                <Ellipsis aria-hidden="true" size={16} />
              </button>
            }
          />
          <DropdownMenuContent align="end" className="w-56">
            {actions.rows}
          </DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      {actions.menu}
      {actions.dialogs}
    </ContextMenu>
  );
}

function UnpinButton(props: {
  disabled: boolean;
  onUnpin(): void;
  title: string;
}) {
  return (
    <button
      aria-label={`Unpin ${props.title}`}
      className="group/pin absolute top-1/2 left-2 z-10 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md border-0 bg-transparent p-0 text-dashboard-text-muted transition-colors hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-dashboard-focus disabled:cursor-not-allowed pointer-coarse:pointer-events-none"
      disabled={props.disabled}
      onClick={props.onUnpin}
      type="button"
    >
      <Pin
        aria-hidden="true"
        className="group-hover/pin:hidden group-focus-visible/pin:hidden"
        size={16}
      />
      <PinOff
        aria-hidden="true"
        className="hidden group-hover/pin:block group-focus-visible/pin:block"
        size={16}
      />
    </button>
  );
}

export function InboxNav(props: {
  phone?: boolean;
  selectedConversationId?: string;
  selectedSpaceId?: string;
}) {
  const data = useInboxData();
  useInboxReturnHere(props.phone ? inboxViewPath("inbox") : undefined);
  const reorderPins = useReorderPinnedThreads();
  const { showActionError } = useThreadActionToasts();
  const onReorderError = useCallback(
    (conversation: Thread) =>
      showActionError(conversation, "Could not reorder"),
    [showActionError],
  );
  const [expanded, setExpanded] = useInFlightExpanded();
  const inFlightId = useId();
  const rows = expanded ? [...data.inFlight, ...data.idleRows] : data.inFlight;
  return (
    <nav
      aria-label="Primary"
      className={cn(
        "thin-scrollbar h-full min-h-0 overflow-y-auto overscroll-contain bg-dashboard-surface-panel pb-6",
        props.phone
          ? "px-2 pt-2"
          : "border-r border-dashboard-border px-3 pt-2",
      )}
    >
      <PaneDestinations phone={props.phone} />
      <SpacesNav
        conversationSpaceId={props.selectedSpaceId}
        phone={props.phone}
        signedIn={data.signedIn}
      />
      {data.inFlight.length > 0 ? (
        <>
          <h2 className={paneSectionHeadingClass}>
            In flight
            <span className={dashboardCountClass}>{data.inFlight.length}</span>
          </h2>
          <PinnedThreadOrder
            conversations={data.inFlightPinned}
            onError={onReorderError}
            reorder={reorderPins}
          >
            <ul
              aria-label="In flight"
              className="m-0 grid gap-0.5 p-0"
              id={inFlightId}
            >
              {rows.map((conversation) => (
                <InFlightRow
                  conversation={conversation}
                  key={conversation.id}
                  phone={props.phone}
                  selected={props.selectedConversationId === conversation.id}
                />
              ))}
            </ul>
          </PinnedThreadOrder>
          {data.idleRows.length > 0 ? (
            <button
              aria-controls={inFlightId}
              aria-expanded={expanded}
              className={cn(
                "mt-0.5 flex w-full cursor-pointer items-center rounded-lg border-0 bg-transparent pr-3 pl-9 text-left font-sans text-sm text-dashboard-text-muted transition-colors hover:bg-dashboard-fill-hover hover:text-dashboard-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus",
                props.phone ? "h-11" : "h-8",
              )}
              onClick={() => setExpanded(!expanded)}
              type="button"
            >
              {expanded ? "Show fewer" : "Show more"}
            </button>
          ) : null}
        </>
      ) : null}
    </nav>
  );
}
