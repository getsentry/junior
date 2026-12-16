import type {
  InboxItemActionBody,
  InboxItemPayload,
} from "@sentry/junior/api/schema";
import pLimit from "p-limit";
import type { RefObject } from "react";

import { useToastManager } from "../components/ui/toast";
import { inboxItemActionArgs, useInboxItemAction } from "./queries";
import type { SnoozeEnd } from "./inboxSnoozes";
import type { InboxCardActions } from "./RowHoverActions";
import { eventSnoozeOf, type EventSnooze } from "./snoozeChoices";
import {
  showReturnedRow,
  type useLeaveCard,
  type useLeaveRow,
} from "./rowMotion";

type ActedRow = {
  items: readonly InboxItemPayload[];
  key: string;
  passing?: ReadonlySet<string>;
  reopen?: string;
  title: string;
};

const ROW_ACTION_REQUESTS = 8;

const FAILED_TITLES: Record<InboxItemActionBody["action"], string> = {
  dismiss: "Could not dismiss",
  done: "Could not mark it done",
  submit: "Could not send your answer",
  take: "Could not take it",
};

function typing(): boolean {
  const focused = document.activeElement;
  return (
    focused instanceof HTMLInputElement ||
    focused instanceof HTMLTextAreaElement ||
    (focused instanceof HTMLElement && focused.isContentEditable)
  );
}

function openRowKey(scroller: HTMLElement): string {
  return (
    scroller.querySelector<HTMLElement>("li[data-inbox-row][data-expanded]")
      ?.dataset["inboxRow"] ??
    document.querySelector<HTMLElement>("[data-inbox-sheet][data-sheet-open]")
      ?.dataset["inboxSheet"] ??
    ""
  );
}

export function useInboxRowActs(options: {
  holdLeaving(items: readonly InboxItemPayload[], held: boolean): void;
  leave: ReturnType<typeof useLeaveRow>;
  leaveCard: ReturnType<typeof useLeaveCard>;
  scroller: RefObject<HTMLElement | null>;
  setExpandedKey(key: string): void;
}) {
  const action = useInboxItemAction();
  const { add, close } = useToastManager();
  const { holdLeaving, leave, leaveCard, scroller, setExpandedKey } = options;

  const act = async (
    row: ActedRow,
    items: readonly InboxItemPayload[],
    body: InboxItemActionBody,
  ): Promise<void> => {
    const toastId = `inbox-action-error:${row.key}`;
    close(toastId);
    const ids = new Set(items.map((item) => item.id));
    const open = row.items.filter((item) => item.status === "open");
    let opened: string | undefined;
    const [only] = items;
    if (body.action !== "take" && open.every((item) => ids.has(item.id))) {
      holdLeaving(open, true);
      opened = leave(row.key, () => holdLeaving(open, false), row.passing);
    } else if (body.action !== "take" && only && items.length === 1) {
      holdLeaving(items, true);
      opened = leaveCard(row.key, only.id, () => holdLeaving(items, false));
    }
    const limit = pLimit(ROW_ACTION_REQUESTS);
    const results = await Promise.allSettled(
      items.map((item) =>
        limit(() => action.mutateAsync(inboxItemActionArgs(item, body))),
      ),
    );
    const failed = items.filter(
      (_, index) => results[index]?.status === "rejected",
    );
    if (failed.length === 0) return;
    const area = scroller.current;
    if (area) {
      if (opened !== undefined && openRowKey(area) === opened && !typing())
        setExpandedKey(row.reopen ?? row.key);
      showReturnedRow(area, row.key);
    }
    const title = FAILED_TITLES[body.action];
    add({
      actionProps: {
        children: "Retry",
        onClick: () => {
          close(toastId);
          const closed = new Set(
            items
              .filter((_, index) => results[index]?.status === "fulfilled")
              .map((item) => item.id),
          );
          const rest = row.items.filter((item) => !closed.has(item.id));
          void act({ ...row, items: rest }, failed, body).catch(() => {});
        },
      },
      description: row.title,
      id: toastId,
      title,
      type: "error",
    });
    throw new Error(title);
  };
  return act;
}

export function inboxCardActions(input: {
  act: ReturnType<typeof useInboxRowActs>;
  leave: ReturnType<typeof useLeaveRow>;
  leaveCard: ReturnType<typeof useLeaveCard>;
  setSnoozeKey(key: string | undefined): void;
  snoozeItem(item: InboxItemPayload, end: SnoozeEnd): void;
  snoozeKey?: string;
}) {
  const { act, leave, leaveCard, setSnoozeKey } = input;
  return (row: ActedRow, options: { snoozed?: boolean }) =>
    (item: InboxItemPayload): InboxCardActions => {
      const menuKey = `${row.key}:${item.id}`;
      const putAway = (release: () => void) =>
        row.passing
          ? leave(row.key, release, row.passing)
          : leaveCard(row.key, item.id, release);
      const snooze = options.snoozed
        ? undefined
        : (end: SnoozeEnd) => {
            setSnoozeKey(undefined);
            putAway(() => input.snoozeItem(item, end));
          };
      const close = (action: "dismiss" | "done") =>
        item.status === "open" && item.canAnswer
          ? () => void act(row, [item], { action }).catch(() => {})
          : undefined;
      const todo = item.todoId !== undefined;
      return {
        eventSnooze: eventSnoozeOf([item], snooze),
        onDismiss: close("dismiss"),
        onDone: todo ? close("done") : undefined,
        onSnooze: snooze,
        onSnoozeMenu: (open) => setSnoozeKey(open ? menuKey : undefined),
        snoozeMenuOpen: input.snoozeKey === menuKey,
      };
    };
}

export function inboxStackActions(input: {
  act: ReturnType<typeof useInboxRowActs>;
  expandedKey: string;
  items: readonly InboxItemPayload[];
  keys: readonly string[];
  snooze(end: SnoozeEnd): void;
  snoozed?: boolean;
  stackKey: string;
  title: string;
}): {
  dismissCount?: number;
  eventSnooze?: EventSnooze | undefined;
  onDismiss?(): void;
  onSnooze?(untilMs: number): void;
} {
  if (input.snoozed) return {};
  const open = input.items.filter(
    (item) =>
      item.status === "open" && item.canAct && item.todoId === undefined,
  );
  const row: ActedRow = {
    items: input.items,
    key: input.stackKey,
    ...(input.keys.includes(input.expandedKey)
      ? { reopen: input.expandedKey }
      : undefined),
    title: input.title,
  };
  return {
    dismissCount: open.length,
    eventSnooze: eventSnoozeOf(input.items, input.snooze),
    onDismiss:
      open.length > 0
        ? () => void input.act(row, open, { action: "dismiss" }).catch(() => {})
        : undefined,
    onSnooze: input.snooze,
  };
}
