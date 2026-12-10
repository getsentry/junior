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
import { useConversationActionToasts } from "../conversations/conversationActionToasts";
import { usePrefetchConversation } from "../conversations/conversationPrefetch";
import { conversationPath } from "../conversations/conversationRoutes";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../conversations/StatusIndicator";
import {
  PinnedConversationOrder,
  usePinnedRowDrag,
} from "../conversations/PinnedConversationOrder";
import {
  ROW_ACTION_BUTTON_CLASS,
  ROW_ACTIONS_REVEAL_CLASS,
} from "../conversations/sidebarRowActions";
import { useInboxRowActions } from "../conversations/useInboxRowActions";
import { useReorderPinnedConversations } from "../conversations/useReorderPinnedConversations";
import { SlackMark } from "../conversations/SlackMark";
import { cn, dashboardCountClass } from "../styles";
import type { Conversation } from "../types";
import { useInboxData } from "./inboxData";
import { useInboxReturnHere, useInFlightExpanded } from "./inboxListState";
import { inboxViewPath } from "./inboxModel";
import { paneEntryClass, PaneDestinations } from "./PaneDestinations";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { SpacesNav } from "../spaces/SpacesNav";

/**
 * Where an In flight Conversation started, when that is not the dashboard:
 * Slack, or a scheduled Automation.
 */
function OriginMark(props: { surface: Conversation["surface"] }) {
  // Up a pixel, like the status dot, so the mark centers on the title's
  // letters and not on its line box.
  const className = "size-4 -translate-y-px text-dashboard-text-faint";
  if (props.surface === "slack")
    return <SlackMark className={cn(className, "p-px")} />;
  if (props.surface === "scheduler")
    return (
      <Zap aria-label="Automation" className={className} strokeWidth={1.9} />
    );
  return <span aria-hidden="true" className="size-4" />;
}

function InFlightRow(props: {
  conversation: Conversation;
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
  // A resting pointer reads the detail, so the row menu opens with it.
  const prefetch = usePrefetchConversation(conversation.id);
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
            // A pin or the origin mark leads the row, where a Space row
            // shows its icon.
            paneEntryClass(props.selected ? "page" : undefined, props.phone),
            // Phones always show the `⋯`, so the title stops before it.
            "max-sm:pr-10",
            // The row shows which Conversation its open menu acts on. The
            // row stays lit while the pointer is on its pin or `⋯`, which
            // sit beside the link, not in it.
            !props.selected &&
              "group-hover:bg-dashboard-fill-hover group-data-popup-open:bg-dashboard-fill-hover group-has-data-popup-open:bg-dashboard-fill-hover",
            // A long press opens the row menu, not the iOS link callout.
            "[-webkit-touch-callout:none]",
          )}
          data-row-menu=""
          draggable={drag ? false : undefined}
          to={conversationPath(conversation.id)}
        >
          {/* The pin takes the origin's place. Its Unpin button sits over
              this cell, outside the link. */}
          {pinned ? (
            <span aria-hidden="true" className="size-4" />
          ) : (
            <OriginMark surface={conversation.surface} />
          )}
          <span
            className={cn(fadeOverflowClass, "text-dashboard-text")}
            ref={fadeWhenOverflowing}
          >
            {conversation.displayTitle}
          </span>
          {/* The `⋯` takes the state's place while it shows. Phones show
              both. */}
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
                  // The `⋯` stays while its menu is open.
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

/**
 * The pin that leads an In flight row. A pointer on it shows Unpin, and a
 * click unpins. A touch passes through to the row, so a tap opens the
 * Conversation and does not unpin by accident; the row menu unpins there.
 */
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

/**
 * The pane, like Google Inbox: no list of Conversations, only the
 * destinations that open a list in the main area, then the viewer's
 * Spaces, then the Conversations in flight, running or pinned, each one
 * click away. Pins drag into a new order here. Every page with destinations
 * shows it.
 */
export function InboxNav(props: {
  /** On a phone the entries are a page, and each opens its list page. */
  phone?: boolean;
  selectedConversationId?: string;
  /** The Space of the selected Conversation. A child is in its root's. */
  selectedSpaceId?: string;
}) {
  const data = useInboxData();
  // On a phone the entries are a screen of their own, so Back from what
  // they open returns here.
  useInboxReturnHere(props.phone ? inboxViewPath("inbox") : undefined);
  const reorderPins = useReorderPinnedConversations();
  const { showActionError } = useConversationActionToasts();
  const onReorderError = useCallback(
    (conversation: Conversation) =>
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
          <h2 className="m-0 flex items-baseline justify-between px-3 pt-5 pb-1 font-sans text-xs font-medium text-dashboard-text-muted">
            In flight
            <span className={dashboardCountClass}>{data.inFlight.length}</span>
          </h2>
          {/* Every pin here shows, in the stored order. The API places
              the pins that a drop leaves out after the ones it lists. */}
          <PinnedConversationOrder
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
          </PinnedConversationOrder>
          {data.idleRows.length > 0 ? (
            // A row of its own, so its text starts where a title does,
            // after the icon column and its gap.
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
