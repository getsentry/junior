import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  inboxSnoozeResourceSchema,
  inboxSnoozeSchema,
  type InboxSnoozeCreateBody,
  type InboxSnoozeResource,
  type InboxSnoozeSubjectBody,
  type InboxSnoozeWake,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";
import { useState } from "react";

import { useToastManager } from "../components/ui/toast";
import { useDebouncedValue } from "../debouncedValue";
import { deleteDashboardResource, fetchDashboardJson, post } from "../http";
import { inboxItemQueryKey, invalidateInboxItemCollections } from "./queries";
import { itemThreadId, type InboxBundle } from "./inboxItemFormat";
import type { CustomSnoozeEnd } from "./snoozeChoices";

const SNOOZES_PATH = "/api/inbox/snoozes";

export type SnoozeEnd = number | CustomSnoozeEnd;

function snoozeEndBody(end: SnoozeEnd) {
  if (typeof end !== "number" && end.untilClosed) {
    return { untilClosed: true as const };
  }
  const untilMs = typeof end === "number" ? end : end.untilMs;
  const triggers = typeof end === "number" ? [] : end.triggers;
  return {
    triggers: triggers.length > 0 ? triggers : undefined,
    wakeAt: untilMs === undefined ? undefined : new Date(untilMs).toISOString(),
  };
}

interface SnoozedRead {
  failed: boolean;
  itemIds?: ReadonlySet<string>;
  itemsUpdatedAtMs: number;
  listUpdatedAtMs: number;
}

function itemSubject(item: InboxItemPayload): InboxSnoozeSubjectBody {
  return item.rootThreadId
    ? { conversationId: item.rootThreadId, inboxItemId: item.id }
    : { inboxItemId: item.id };
}

function rowSubject(bundle: InboxBundle): InboxSnoozeSubjectBody {
  if (!bundle.threadId) return { inboxItemId: bundle.newest.id };
  return bundle.key === bundle.threadId
    ? { conversationId: bundle.threadId }
    : { conversationId: bundle.threadId, inboxItemId: bundle.key };
}

export function useInboxSnoozes(read: SnoozedRead) {
  const queryClient = useQueryClient();
  const toast = useToastManager();
  const [hidden, setHidden] = useState<ReadonlyMap<string, number>>(new Map());
  const [waking, setWaking] = useState<ReadonlySet<string>>(new Set());
  const [openedWakes, setOpenedWakes] = useState<
    ReadonlyMap<string, InboxSnoozeWake>
  >(new Map());
  const [savedAtMs, setSavedAtMs] = useState(-Infinity);
  const [changing, setChanging] = useState(0);
  const changedAtMs = changing > 0 ? Infinity : savedAtMs;
  const startChange = () => setChanging((count) => count + 1);
  const endChange = (saved?: number) => {
    if (saved !== undefined) setSavedAtMs((last) => Math.max(last, saved));
    setChanging((count) => count - 1);
  };
  const hide = (key: string, savedAtMs: number | undefined) =>
    setHidden((current) => {
      const next = new Map(current);
      if (savedAtMs === undefined) next.delete(key);
      else next.set(key, savedAtMs);
      return next;
    });
  const hiddenNow = (key: string) =>
    (hidden.get(key) ?? -Infinity) >= read.listUpdatedAtMs;
  const save = async (
    key: string,
    subject: InboxSnoozeSubjectBody,
    end: SnoozeEnd,
  ) => {
    hide(key, Infinity);
    startChange();
    try {
      const body: InboxSnoozeCreateBody = { ...subject, ...snoozeEndBody(end) };
      await post(inboxSnoozeSchema, SNOOZES_PATH, body);
    } catch {
      hide(key, undefined);
      endChange();
      toast.add({ title: "The row could not be snoozed", type: "error" });
      return;
    }
    const saved = Date.now();
    await invalidateInboxItemCollections(queryClient);
    hide(key, saved);
    endChange(saved);
  };
  const unsnooze = async (
    itemIds: readonly string[],
    subject: InboxSnoozeSubjectBody,
  ) => {
    setWaking((current) => new Set([...current, ...itemIds]));
    startChange();
    try {
      await deleteDashboardResource(SNOOZES_PATH, subject);
      const saved = Date.now();
      await invalidateInboxItemCollections(queryClient);
      endChange(saved);
    } catch {
      endChange();
      toast.add({ title: "The row could not be woken", type: "error" });
    } finally {
      setWaking((current) => {
        const next = new Set(current);
        for (const id of itemIds) next.delete(id);
        return next;
      });
    }
  };
  const snooze = (bundle: InboxBundle, end: SnoozeEnd) =>
    save(bundle.key, rowSubject(bundle), end);
  const snoozeItem = (item: InboxItemPayload, end: SnoozeEnd) =>
    save(item.id, itemSubject(item), end);
  const wake = (bundle: InboxBundle) =>
    unsnooze(
      bundle.items.map((item) => item.id),
      rowSubject(bundle),
    );
  const wakeItem = (item: InboxItemPayload) =>
    unsnooze([item.id], itemSubject(item));
  const wakeOpened = (item: InboxItemPayload) =>
    item.wake !== undefined && openedWakes.get(item.id) === item.wake;
  const openWoken = (items: readonly InboxItemPayload[]) => {
    const woken = items.filter((item) => item.wake && !wakeOpened(item));
    if (woken.length === 0) return;
    const mark = (opened: boolean) =>
      setOpenedWakes((current) => {
        const next = new Map(current);
        for (const item of woken) {
          if (opened && item.wake) next.set(item.id, item.wake);
          else if (next.get(item.id) === item.wake) next.delete(item.id);
        }
        return next;
      });
    mark(true);
    deleteDashboardResource(`${SNOOZES_PATH}/wakes`, {
      inboxItemIds: woken.map((item) => item.id),
    }).catch(() => mark(false));
  };
  return {
    hides: (item: InboxItemPayload) =>
      [item.id, item.rootThreadId, itemThreadId(item), ...item.threadIds].some(
        (key) => key !== undefined && hiddenNow(key),
      ),
    hidesItem: (itemId: string): boolean | undefined =>
      read.failed || !read.itemIds || read.itemsUpdatedAtMs <= changedAtMs
        ? undefined
        : read.itemIds.has(itemId),
    failed: read.failed,
    openWoken,
    wakeOpened,
    snooze,
    snoozeItem,
    wake,
    wakeItem,
    waking: (itemId: string) => waking.has(itemId),
  };
}

export function useSnoozeInboxItem() {
  const queryClient = useQueryClient();
  const toast = useToastManager();
  return async (item: InboxItemPayload, end: SnoozeEnd) => {
    try {
      const body: InboxSnoozeCreateBody = {
        ...itemSubject(item),
        ...snoozeEndBody(end),
      };
      await post(inboxSnoozeSchema, SNOOZES_PATH, body);
    } catch {
      toast.add({ title: "The item could not be snoozed", type: "error" });
      return;
    }
    await Promise.all([
      invalidateInboxItemCollections(queryClient),
      queryClient.invalidateQueries({
        exact: true,
        queryKey: inboxItemQueryKey(item.id),
      }),
    ]);
  };
}

type SnoozeResourceRead =
  | { state: "empty" | "invalid" | "loading" | "unavailable" }
  | { resource: InboxSnoozeResource; state: "found" };

export function useSnoozeResource(url: string): SnoozeResourceRead {
  const settled = useDebouncedValue(url);
  const query = useQuery({
    enabled: settled !== "" && URL.canParse(settled),
    queryFn: () =>
      fetchDashboardJson(
        inboxSnoozeResourceSchema,
        `${SNOOZES_PATH}/resource?${new URLSearchParams({ url: settled })}`,
      ),
    queryKey: ["inbox-snooze-resource", settled],
    retry: false,
    staleTime: 60_000,
  });
  if (url === "") return { state: "empty" };
  if (!URL.canParse(url)) return { state: "invalid" };
  if (settled !== url || query.isPending) return { state: "loading" };
  return query.data
    ? { resource: query.data, state: "found" }
    : { state: "unavailable" };
}
