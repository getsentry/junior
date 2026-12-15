import { useState, type ReactNode } from "react";
import { Link } from "react-router";

import {
  browserMenuOnLinks,
  ContextMenu,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import { useThreadDensity } from "../threads/threadDensity";
import { useInboxRowActions } from "../threads/useInboxRowActions";
import { cn } from "../styles";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import type { Thread } from "../types";
import { INBOX_STACK_CLASS } from "./inboxRowStyles";
import { onLinkOpen, openOnClick, useOpenPath } from "./rowClick";
import { itemNeedsViewer, type InboxBundle } from "./inboxItemFormat";
import { RowDismissButton } from "./RowDismissButton";
import { RowSnoozeButton } from "./RowSnoozeDismiss";
import type { EventSnooze } from "./snoozeChoices";

const QUIET_BUTTON_CLASS =
  "cursor-pointer rounded-md border-0 bg-transparent px-2.5 py-1 font-sans text-xs text-dashboard-text-muted hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-dashboard-focus";

function itemCount(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

export const STACK_FOLD = 4;

export function InboxStack(props: {
  children: ReactNode;
  conversation?: Thread;
  expandedKey: string;
  keys: readonly string[];
  dismissCount?: number;
  onDismiss?(): void;
  eventSnooze?: EventSnooze | undefined;
  onSnooze?(untilMs: number): void;
  onSnoozeMenu(open: boolean): void;
  onOpen?(): void;
  snoozeMenuOpen: boolean;
  path: string;
  stackKey: string;
  title: string;
}) {
  const openIndex = props.keys.indexOf(props.expandedKey);
  const [unfolded, setUnfolded] = useState(false);
  const [density] = useThreadDensity();
  const more = props.keys.length - STACK_FOLD;
  const folded = more > 0 && !unfolded && openIndex < STACK_FOLD;
  const openPath = useOpenPath(props.path);
  const headerClick = openOnClick((event) => {
    props.onOpen?.();
    openPath(event);
  });
  const stack = {
    "aria-label": props.title,
    className: INBOX_STACK_CLASS,
    "data-inbox-stack": props.stackKey,
  };
  const body = (
    <>
      <div
        className="flex min-h-7 min-w-0 cursor-pointer items-center gap-2 pr-1 pl-2.5"
        data-inbox-stack-head=""
        {...headerClick}
      >
        <Link
          className={cn(
            "mr-auto flex min-w-0 rounded-sm text-sm font-medium text-dashboard-text-muted no-underline hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus",
            "[-webkit-touch-callout:none]",
          )}
          {...onLinkOpen(props.onOpen)}
          data-row-menu=""
          to={props.path}
        >
          <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
            {props.title}
          </span>
        </Link>
        {props.onDismiss ? (
          <RowDismissButton
            look="quiet"
            name={`Dismiss ${itemCount(props.dismissCount ?? props.keys.length)} in this stack`}
            onClick={props.onDismiss}
          />
        ) : null}
        {props.onSnooze ? (
          <RowSnoozeButton
            eventSnooze={props.eventSnooze}
            look="quiet"
            name={`Snooze ${itemCount(props.keys.length)} in this stack`}
            onOpenChange={props.onSnoozeMenu}
            onSnooze={props.onSnooze}
            open={props.snoozeMenuOpen}
          />
        ) : null}
        <span className="px-1 text-xs text-dashboard-text-muted tabular-nums">
          {props.keys.length}
          <span className="sr-only"> items</span>
        </span>
      </div>
      <ul
        className={cn(
          "m-0 grid p-0 [&>li]:mx-0 [&>li[data-expanded]]:my-2",
          density === "comfortable" ? "gap-2" : "gap-1.5",
          folded && "[&>li:nth-child(n+5)]:hidden",
        )}
        data-dock-list=""
      >
        {props.children}
      </ul>
      {folded ? (
        <button
          className={cn(QUIET_BUTTON_CLASS, "justify-self-start")}
          onClick={() => setUnfolded(true)}
          type="button"
        >
          +{more} more in this Thread
        </button>
      ) : null}
    </>
  );
  return props.conversation ? (
    <StackMenu conversation={props.conversation} stack={stack}>
      {body}
    </StackMenu>
  ) : (
    <li {...stack}>{body}</li>
  );
}

function StackMenu(props: {
  children: ReactNode;
  conversation: Thread;
  stack: { className: string };
}) {
  const actions = useInboxRowActions(props.conversation, { selected: false });
  return (
    <ContextMenu onOpenChange={actions.onMenuOpenChange}>
      <ContextMenuTrigger
        {...props.stack}
        {...browserMenuOnLinks}
        className={cn(props.stack.className, "select-text")}
        render={<li />}
      >
        {props.children}
      </ContextMenuTrigger>
      {actions.menu}
      {actions.dialogs}
    </ContextMenu>
  );
}

export function stackRows(
  bundle: InboxBundle,
  keyOf: (id: string) => string,
  todo = false,
) {
  const keys = bundle.items.map((item) => keyOf(item.id));
  return bundle.items.map((item, index) => ({
    item,
    key: keys[index] ?? item.id,
    passing:
      todo &&
      !bundle.items.some((other) => other !== item && itemNeedsViewer(other))
        ? new Set(keys)
        : undefined,
  }));
}

export const STACK_ROW_KEYS = {
  fyi: (id: string) => `fyi:${id}`,
  grabs: (id: string) => `grabs:${id}`,
  snoozed: (id: string) => id,
  todo: (id: string) => `todo:${id}`,
};
