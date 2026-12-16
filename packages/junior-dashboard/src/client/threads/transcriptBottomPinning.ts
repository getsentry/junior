import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefCallback,
  type RefObject,
} from "react";

import type { ThreadReportEvent } from "@sentry/junior/api/schema";

import type { ThreadTranscript } from "../types";
import type { TranscriptViewMode } from "./transcriptRenderModel";
import {
  isWindowRoot,
  preferredExplicitScrollBehavior,
  scrollRootFor,
  scrollSnapshot,
  setScrollTop,
  viewportBounds,
} from "./transcriptScrollRoot";
import {
  captureRowAnchor,
  captureScrollAnchor,
  scrollAnchorShift,
  type ScrollAnchor,
} from "./transcriptScrollAnchor";

const BOTTOM_PROXIMITY_PX = 96;
const HISTORY_PAGE_PROXIMITY_PX = 600;
const FAR_FROM_BOTTOM_VIEWPORTS = 2;
const USER_SCROLL_DELTA_PX = 2;
const UNREAD_START_OFFSET_PX = 48;
const TALL_ROW_TOP_GAP_PX = 48;

type PositionMeasureSource = "measure" | "scroll";

export type TranscriptFollowIntent = "follow" | "pause" | "preserve";

export type ShowTranscriptRow = (
  row: Element,
  options?: { instant?: boolean },
) => boolean;

export type ScrollSnapshot = {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
};

type BottomPinResult = {
  anchorRef: RefObject<HTMLDivElement | null>;
  contentElement: HTMLDivElement | null;
  contentRef: RefCallback<HTMLDivElement>;
  hasPendingUpdate: boolean;
  jumpToBottom: () => void;
  showRow: ShowTranscriptRow;
  scrollAnchorKey: () => string | undefined;
  showJumpToLatest: boolean;
};

const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

export function isNearScrollBottom(
  snapshot: ScrollSnapshot,
  thresholdPx = BOTTOM_PROXIMITY_PX,
): boolean {
  const remaining =
    snapshot.scrollHeight - snapshot.scrollTop - snapshot.clientHeight;
  return remaining <= thresholdPx;
}

export function transcriptJuniorMessageVersion(
  conversation: ThreadTranscript | undefined,
): string {
  if (!conversation) return "empty";
  for (let index = conversation.events.length - 1; index >= 0; index -= 1) {
    const event = conversation.events[index]!;
    const data = event.data;
    if (data.type === "message" && data.role === "assistant") {
      return [
        event.seq,
        event.createdAt,
        data.messageId,
        data.redacted ? "redacted" : (data.text?.length ?? 0),
      ].join(":");
    }
    if (data.type === "assistant_message" && data.parts.length > 0) {
      const lastPart = data.parts.at(-1);
      return [
        event.seq,
        event.createdAt,
        data.parts.length,
        lastPart?.redacted ? "redacted" : (lastPart?.text?.length ?? 0),
      ].join(":");
    }
  }
  return "empty";
}

export function transcriptBottomVersion(
  conversation: ThreadTranscript | undefined,
  view: TranscriptViewMode = "rich",
): string {
  if (!conversation) return "empty";

  let last: ThreadReportEvent | undefined;
  for (let index = conversation.events.length - 1; index >= 0; index -= 1) {
    const event = conversation.events[index]!;
    if (view === "rich" && !changesVisibleTranscript(event)) continue;
    last = event;
    break;
  }

  return [
    conversation.threadId,
    conversation.status,
    last?.seq ?? "",
    last?.createdAt ?? "",
    eventTailVersion(last),
  ].join("|");
}

function changesVisibleTranscript(event: ThreadReportEvent): boolean {
  const data = event.data;
  if (data.type === "turn_lifecycle") return data.state === "failed";
  return (
    data.type === "message" ||
    (data.type === "assistant_message" && data.parts.length > 0) ||
    data.type === "tool_calls" ||
    data.type === "subagent" ||
    data.type === "structured_event" ||
    data.type === "attachments_delivered" ||
    data.type === "compaction"
  );
}

type EventData<T extends ThreadReportEvent["data"]["type"]> = Extract<
  ThreadReportEvent["data"],
  { type: T }
>;
type EventTailVersions = {
  [T in ThreadReportEvent["data"]["type"]]: (
    data: EventData<T>,
    event: ThreadReportEvent,
  ) => string;
};

const EVENT_TAIL_VERSIONS = {
  message: (data) =>
    [
      data.type,
      data.role,
      data.messageId,
      data.redacted ? "redacted" : (data.text?.length ?? 0),
      data.eventType ?? "",
    ].join(":"),
  assistant_message: (data) => {
    const parts = data.parts;
    const lastPart = parts.at(-1);
    return [
      data.type,
      parts.length,
      lastPart?.redacted ? "redacted" : (lastPart?.text?.length ?? 0),
    ].join(":");
  },
  tool_calls: (data) => {
    const call = data.calls.at(-1);
    return [
      data.type,
      data.calls.length,
      call?.toolCallId ?? "",
      call?.name ?? "",
      call?.status ?? "",
      call?.output === undefined ? "" : "output",
    ].join(":");
  },
  subagent: (data) =>
    [
      data.type,
      data.childThreadId,
      data.status,
      data.subagentKind,
      data.parentToolCallId ?? "",
    ].join(":"),
  turn_lifecycle: (data) =>
    [
      data.type,
      data.turnId,
      data.state,
      "failureCode" in data ? data.failureCode : "",
      "failureReason" in data ? (data.failureReason ?? "") : "",
    ].join(":"),
  structured_event: (data) =>
    [
      data.type,
      data.namespace,
      data.name,
      data.version,
      data.presentation.title,
      data.presentation.preview?.length ?? 0,
    ].join(":"),
  message_handled: (data) => [data.type, data.messageId].join(":"),
  attachments_delivered: (data) =>
    [
      data.type,
      data.attachments.length,
      ...data.attachments.map(
        (attachment) =>
          `${attachment.id}:${attachment.filename}:${attachment.bytes}`,
      ),
    ].join(":"),
  compaction: (data, event) =>
    [data.type, data.summary?.length ?? 0, event.createdAt].join(":"),
  guardian_action_reviewed: (data) =>
    [data.type, data.turnId, data.toolCallId, data.decision].join(":"),
  turn_context: (data) =>
    [data.type, data.turnId, data.pluginName, data.kind, data.version].join(
      ":",
    ),
  reply_posted: (data, event) => `${data.type}:${event.seq}`,
  reaction_added: (data) => [data.type, data.messageId, data.emoji].join(":"),
} satisfies EventTailVersions;

function dataTailVersion<T extends ThreadReportEvent["data"]["type"]>(
  data: EventData<T>,
  event: ThreadReportEvent,
): string {
  const version: EventTailVersions[T] = EVENT_TAIL_VERSIONS[data.type];
  return version(data, event);
}

function eventTailVersion(event: ThreadReportEvent | undefined): string {
  if (!event) return "";
  const data = event.data;
  if (!Object.hasOwn(EVENT_TAIL_VERSIONS, data.type)) {
    return `${(data as { type?: string }).type ?? "unknown"}:${event.seq}`;
  }
  return dataTailVersion(data, event);
}

export function shouldAutoPinTranscriptBottom(input: {
  enabled: boolean;
  following: boolean;
}): boolean {
  return input.enabled && input.following;
}

export function terminalReplyPinState(input: {
  enabled: boolean;
  following: boolean;
  juniorMessageChanged: boolean;
  pending: boolean;
  wasEnabled: boolean;
}): { pending: boolean; pin: boolean } {
  if (input.enabled) return { pending: false, pin: false };
  const pending =
    input.pending || (input.wasEnabled && !input.enabled && input.following);
  if (pending && input.juniorMessageChanged) {
    return { pending: false, pin: true };
  }
  return { pending, pin: false };
}

export function shouldShowJumpToLatest(input: {
  enabled: boolean;
  endsAtLatest?: boolean | undefined;
  farFromBottom?: boolean;
  following: boolean;
  hasPendingUpdate: boolean;
  openedAtUnread?: boolean;
}): boolean {
  return (
    !input.following &&
    (input.endsAtLatest === false ||
      Boolean(input.openedAtUnread) ||
      Boolean(input.farFromBottom) ||
      (input.enabled && input.hasPendingUpdate))
  );
}

export function isFarFromScrollBottom(snapshot: ScrollSnapshot): boolean {
  const remaining =
    snapshot.scrollHeight - snapshot.scrollTop - snapshot.clientHeight;
  return remaining > snapshot.clientHeight * FAR_FROM_BOTTOM_VIEWPORTS;
}

function isAtScrollEnd(snapshot: ScrollSnapshot): boolean {
  return snapshot.scrollHeight - snapshot.scrollTop - snapshot.clientHeight < 1;
}

export function transcriptFollowIntent(input: {
  previousScrollTop: number | null;
  snapshot: ScrollSnapshot;
  source: PositionMeasureSource;
}): TranscriptFollowIntent {
  if (
    input.source === "scroll" &&
    input.previousScrollTop != null &&
    input.snapshot.scrollTop < input.previousScrollTop - USER_SCROLL_DELTA_PX
  ) {
    return isAtScrollEnd(input.snapshot) ? "preserve" : "pause";
  }

  if (input.source === "scroll" && isNearScrollBottom(input.snapshot)) {
    return "follow";
  }
  return "preserve";
}

export function programmaticSettleScrollAction(input: {
  intent: TranscriptFollowIntent;
  snapshot: ScrollSnapshot;
}): "ignore" | "pause" {
  if (input.intent === "pause" && !isNearScrollBottom(input.snapshot)) {
    return "pause";
  }
  return "ignore";
}

export function usePinnedTranscriptBottom(input: {
  threadId?: string | undefined;
  enabled: boolean;
  endsAtLatest?: boolean;
  historyVersion: string;
  juniorMessageVersion: string;
  pinRequestVersion?: number | undefined;
  startAtLink?: boolean | undefined;
  startAtUnread?: boolean | undefined;
  view: TranscriptViewMode;
  versions: Record<TranscriptViewMode, string>;
}): BottomPinResult {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const contentElementRef = useRef<HTMLDivElement | null>(null);
  const enabledRef = useRef(input.enabled);
  const endsAtLatestRef = useRef(true);
  endsAtLatestRef.current = input.endsAtLatest ?? true;
  const followingRef = useRef(false);
  const initializedRef = useRef(false);
  const startedRef = useRef<string | null>(null);
  const previousScrollTopRef = useRef<number | null>(null);
  const restoredScrollTopRef = useRef<number | null>(null);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const holdsShownRowRef = useRef(false);
  const pinRequestVersionRef = useRef(input.pinRequestVersion ?? 0);
  const juniorMessageVersionRef = useRef(input.juniorMessageVersion);
  const terminalEnabledRef = useRef(input.enabled);
  const terminalPinPendingRef = useRef(false);
  const versionsRef = useRef(input.versions);
  const programmaticScrollGenerationRef = useRef(0);
  const [following, setFollowing] = useState(false);
  const [farFromBottom, setFarFromBottom] = useState(false);
  const [hasPendingUpdate, setHasPendingUpdate] = useState(false);
  const [openedAtUnread, setOpenedAtUnread] = useState(false);
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(
    null,
  );

  const contentRef = useCallback((node: HTMLDivElement | null) => {
    contentElementRef.current = node;
    setContentElement(node);
  }, []);

  useEffect(() => {
    enabledRef.current = input.enabled;
    if (!input.enabled) setHasPendingUpdate(false);
  }, [input.enabled]);

  const awaitingUnreadMarkerRef = useRef(false);
  const setFollowingIntent = useCallback((value: boolean) => {
    followingRef.current = value;
    setFollowing(value);
    if (value) setOpenedAtUnread(false);
    else awaitingUnreadMarkerRef.current = false;
  }, []);

  const rememberPlace = useCallback(() => {
    const content = contentElementRef.current;
    const root = scrollRootFor(content);
    if (!content || !root) return;
    holdsShownRowRef.current = false;
    scrollAnchorRef.current = captureScrollAnchor(
      content,
      viewportBounds(root),
    );
  }, []);

  const restorePlace = useCallback(() => {
    const content = contentElementRef.current;
    const root = scrollRootFor(content);
    const anchor = scrollAnchorRef.current;
    if (!content || !root) return;
    const shift = anchor
      ? scrollAnchorShift(content, viewportBounds(root), anchor)
      : null;
    if (shift !== null && Math.abs(shift) >= 1) {
      const scrollTop = scrollSnapshot(root).scrollTop + shift;
      setScrollTop(root, scrollTop);
      const restored = scrollSnapshot(root).scrollTop;
      previousScrollTopRef.current = restored;
      restoredScrollTopRef.current = restored;
    }
    if (shift === null || !holdsShownRowRef.current) rememberPlace();
  }, [rememberPlace]);

  const stopFollowing = useCallback(() => {
    if (!followingRef.current) return;
    programmaticScrollGenerationRef.current = 0;
    setFollowingIntent(false);
  }, [setFollowingIntent]);

  const leaveBottom = useCallback(() => {
    const root = scrollRootFor(contentElementRef.current);
    if (!root || scrollSnapshot(root).scrollTop <= 0) return;
    stopFollowing();
  }, [stopFollowing]);

  const measurePosition = useCallback(
    (source: PositionMeasureSource) => {
      const root = scrollRootFor(contentElementRef.current);
      if (!root) return;

      const snapshot = scrollSnapshot(root);
      const previousScrollTop = previousScrollTopRef.current;
      previousScrollTopRef.current = snapshot.scrollTop;
      setFarFromBottom(isFarFromScrollBottom(snapshot));

      if (source === "scroll") {
        const restored = restoredScrollTopRef.current;
        restoredScrollTopRef.current = null;
        if (restored !== null && Math.abs(snapshot.scrollTop - restored) < 1) {
          return;
        }
        rememberPlace();
      }

      const intent = transcriptFollowIntent({
        previousScrollTop,
        snapshot,
        source,
      });

      if (source === "scroll" && programmaticScrollGenerationRef.current > 0) {
        if (programmaticSettleScrollAction({ intent, snapshot }) === "pause") {
          programmaticScrollGenerationRef.current = 0;
          setFollowingIntent(false);
        }
        return;
      }

      if (intent === "follow") {
        if (!endsAtLatestRef.current) return;
        setFollowingIntent(true);
        setHasPendingUpdate(false);
        return;
      }

      if (intent === "pause") {
        setFollowingIntent(false);
      }
    },
    [rememberPlace, setFollowingIntent],
  );

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior) => {
      const root = scrollRootFor(contentElementRef.current);
      if (!root) return;

      const suppressSettleNoise = followingRef.current;
      const generation = suppressSettleNoise
        ? ++programmaticScrollGenerationRef.current
        : 0;
      setScrollTop(root, scrollSnapshot(root).scrollHeight, behavior);

      const settleProgrammaticScroll = () => {
        if (
          suppressSettleNoise &&
          programmaticScrollGenerationRef.current !== generation
        ) {
          return;
        }
        if (suppressSettleNoise) programmaticScrollGenerationRef.current = 0;
        const settled = scrollSnapshot(root);
        if (!isNearScrollBottom(settled)) return;
        previousScrollTopRef.current = settled.scrollTop;
        if (enabledRef.current && followingRef.current) {
          setFollowingIntent(true);
          setHasPendingUpdate(false);
        }
      };

      if (behavior === "smooth") {
        window.setTimeout(settleProgrammaticScroll, 400);
        return;
      }

      requestAnimationFrame(() => {
        requestAnimationFrame(settleProgrammaticScroll);
      });
    },
    [setFollowingIntent],
  );

  const showRow = useCallback(
    (row: Element, options?: { instant?: boolean }): boolean => {
      const root = scrollRootFor(contentElementRef.current);
      if (!root) return false;
      const bounds = viewportBounds(root);
      const rect = row.getBoundingClientRect();
      const viewportHeight = bounds.bottom - bounds.top;
      const holdShownRow = () => {
        scrollAnchorRef.current = captureRowAnchor(row, viewportBounds(root));
        holdsShownRowRef.current = scrollAnchorRef.current !== null;
      };
      const offset =
        rect.top -
        bounds.top -
        (rect.height > viewportHeight
          ? TALL_ROW_TOP_GAP_PX
          : (viewportHeight - rect.height) / 2);
      stopFollowing();
      if (Math.abs(offset) < 1) {
        holdShownRow();
        return true;
      }
      const scrollTop = Math.max(0, scrollSnapshot(root).scrollTop + offset);
      const behavior = options?.instant
        ? "auto"
        : preferredExplicitScrollBehavior();
      setScrollTop(root, scrollTop, behavior);
      if (behavior === "smooth") {
        holdsShownRowRef.current = false;
        scrollAnchorRef.current = null;
        return true;
      }
      const snapshot = scrollSnapshot(root);
      previousScrollTopRef.current = snapshot.scrollTop;
      restoredScrollTopRef.current = snapshot.scrollTop;
      holdShownRow();
      return true;
    },
    [stopFollowing],
  );

  const openAtUnreadMarker = useCallback((): boolean => {
    const content = contentElementRef.current;
    const root = scrollRootFor(content);
    const marker = content?.querySelector("[data-transcript-unread-marker]");
    if (!root || !marker) return false;
    awaitingUnreadMarkerRef.current = false;
    const offset =
      marker.getBoundingClientRect().top - viewportBounds(root).top;
    setScrollTop(
      root,
      Math.max(
        0,
        scrollSnapshot(root).scrollTop + offset - UNREAD_START_OFFSET_PX,
      ),
    );
    const snapshot = scrollSnapshot(root);
    previousScrollTopRef.current = snapshot.scrollTop;
    restoredScrollTopRef.current = snapshot.scrollTop;
    const atBottom = endsAtLatestRef.current && isNearScrollBottom(snapshot);
    setFollowingIntent(atBottom);
    setOpenedAtUnread(!atBottom);
    rememberPlace();
    return true;
  }, [rememberPlace, setFollowingIntent]);

  useBrowserLayoutEffect(() => {
    if (!contentElement || !input.threadId) return;
    const start = `${input.threadId}:${input.startAtLink ? "link" : "start"}`;
    if (startedRef.current === start) return;

    const root = scrollRootFor(contentElement);
    if (!root) return;

    startedRef.current = start;
    setHasPendingUpdate(false);
    if (input.startAtLink) {
      previousScrollTopRef.current = scrollSnapshot(root).scrollTop;
      setFollowingIntent(false);
      return;
    }
    if (input.startAtUnread && openAtUnreadMarker()) return;

    setScrollTop(root, scrollSnapshot(root).scrollHeight);
    previousScrollTopRef.current = scrollSnapshot(root).scrollTop;
    setFollowingIntent(true);
    awaitingUnreadMarkerRef.current = Boolean(input.startAtUnread);
  }, [
    contentElement,
    input.threadId,
    input.startAtLink,
    input.startAtUnread,
    openAtUnreadMarker,
    setFollowingIntent,
  ]);

  const followLatest = useCallback(() => {
    if (awaitingUnreadMarkerRef.current && openAtUnreadMarker()) return;
    if (!endsAtLatestRef.current) {
      setFollowingIntent(false);
      restorePlace();
      return;
    }
    scrollToBottom("auto");
  }, [openAtUnreadMarker, restorePlace, scrollToBottom, setFollowingIntent]);

  const syncAfterLayoutChange = useCallback(() => {
    if (followingRef.current) {
      followLatest();
      return;
    }

    restorePlace();
    measurePosition("measure");
  }, [followLatest, measurePosition, restorePlace]);

  useBrowserLayoutEffect(() => {
    syncAfterLayoutChange();
  }, [input.historyVersion, syncAfterLayoutChange]);

  useBrowserLayoutEffect(() => {
    const tailChanged =
      versionsRef.current[input.view] !== input.versions[input.view];
    versionsRef.current = input.versions;
    const wasEnabled = enabledRef.current;
    if (initializedRef.current && !tailChanged && wasEnabled === input.enabled)
      return;

    const shouldTrack = input.enabled || wasEnabled;
    enabledRef.current = input.enabled;
    if (!shouldTrack) return;

    const wasInitialized = initializedRef.current;
    if (!initializedRef.current) {
      initializedRef.current = true;
    }

    if (input.enabled && !wasEnabled) {
      const root = scrollRootFor(contentElementRef.current);
      if (root) {
        setFollowingIntent(isNearScrollBottom(scrollSnapshot(root)));
      }
    }

    if (
      shouldAutoPinTranscriptBottom({
        enabled: input.enabled,
        following: followingRef.current,
      })
    ) {
      followLatest();
      setHasPendingUpdate(false);
      return;
    }

    if (input.enabled && wasInitialized) {
      setHasPendingUpdate(true);
    }
  }, [
    input.enabled,
    input.view,
    input.versions.rich,
    input.versions.raw,
    followLatest,
    setFollowingIntent,
  ]);

  useEffect(() => {
    if (typeof window === "undefined" || !contentElement) return;

    const root = scrollRootFor(contentElement);
    if (!root) return;

    const target: GlobalEventHandlers = root;
    const onScroll = () => measurePosition("scroll");
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) leaveBottom();
    };
    let touchTopY: number | null = null;
    const onTouchStart = (event: TouchEvent) => {
      touchTopY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y === undefined || touchTopY === null) return;
      if (y > touchTopY + USER_SCROLL_DELTA_PX) leaveBottom();
      touchTopY = Math.min(touchTopY, y);
    };

    measurePosition("measure");
    rememberPlace();
    target.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    target.addEventListener("wheel", onWheel, { passive: true });
    target.addEventListener("touchstart", onTouchStart, {
      passive: true,
    });
    target.addEventListener("touchmove", onTouchMove, {
      passive: true,
    });
    window.addEventListener("resize", syncAfterLayoutChange);
    return () => {
      target.removeEventListener("scroll", onScroll, { capture: true });
      target.removeEventListener("wheel", onWheel);
      target.removeEventListener("touchstart", onTouchStart);
      target.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("resize", syncAfterLayoutChange);
    };
  }, [
    contentElement,
    leaveBottom,
    measurePosition,
    rememberPlace,
    syncAfterLayoutChange,
  ]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    if (!contentElement) return;

    const observer = new ResizeObserver(() => {
      syncAfterLayoutChange();
    });
    observer.observe(contentElement);
    const root = scrollRootFor(contentElement);
    if (root && !isWindowRoot(root)) observer.observe(root);
    return () => observer.disconnect();
  }, [contentElement, syncAfterLayoutChange]);

  const jumpToBottom = useCallback(() => {
    awaitingUnreadMarkerRef.current = false;
    setFollowingIntent(true);
    setHasPendingUpdate(false);
    scrollToBottom(preferredExplicitScrollBehavior());
  }, [scrollToBottom, setFollowingIntent]);

  useBrowserLayoutEffect(() => {
    const juniorMessageChanged =
      juniorMessageVersionRef.current !== input.juniorMessageVersion;
    juniorMessageVersionRef.current = input.juniorMessageVersion;
    const state = terminalReplyPinState({
      enabled: input.enabled,
      following: followingRef.current,
      juniorMessageChanged,
      pending: terminalPinPendingRef.current,
      wasEnabled: terminalEnabledRef.current,
    });
    terminalEnabledRef.current = input.enabled;
    terminalPinPendingRef.current = state.pending;
    if (!state.pin) return;
    setFollowingIntent(true);
    setHasPendingUpdate(false);
    scrollToBottom("auto");
  }, [
    input.enabled,
    input.juniorMessageVersion,
    scrollToBottom,
    setFollowingIntent,
  ]);

  useBrowserLayoutEffect(() => {
    const version = input.pinRequestVersion ?? 0;
    if (version === pinRequestVersionRef.current) return;
    pinRequestVersionRef.current = version;
    awaitingUnreadMarkerRef.current = false;
    setFollowingIntent(true);
    setHasPendingUpdate(false);
    scrollToBottom("auto");
  }, [input.pinRequestVersion, scrollToBottom, setFollowingIntent]);

  const scrollAnchorKey = useCallback(() => scrollAnchorRef.current?.key, []);

  return useMemo(
    () => ({
      anchorRef,
      contentElement,
      contentRef,
      hasPendingUpdate,
      jumpToBottom,
      scrollAnchorKey,
      showRow,
      showJumpToLatest: shouldShowJumpToLatest({
        enabled: input.enabled,
        endsAtLatest: input.endsAtLatest,
        farFromBottom,
        following,
        hasPendingUpdate,
        openedAtUnread,
      }),
    }),
    [
      contentElement,
      contentRef,
      farFromBottom,
      following,
      hasPendingUpdate,
      input.enabled,
      input.endsAtLatest,
      jumpToBottom,
      openedAtUnread,
      scrollAnchorKey,
      showRow,
    ],
  );
}

export const TranscriptJumpToLatestContext = createContext<
  (() => void) | undefined
>(undefined);

export function useAutoLoadHistoryPage(input: {
  edge: "bottom" | "top";
  enabled: boolean;
  historyVersion: string;
  onLoad: () => void;
}): RefCallback<HTMLElement> {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const onLoadRef = useRef(input.onLoad);
  onLoadRef.current = input.onLoad;

  useEffect(() => {
    if (!input.enabled || !sentinel) return;
    if (typeof IntersectionObserver === "undefined") return;

    const root = scrollRootFor(sentinel);
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        onLoadRef.current();
      },
      {
        root: root && !isWindowRoot(root) ? root : null,
        rootMargin:
          input.edge === "top"
            ? `${HISTORY_PAGE_PROXIMITY_PX}px 0px 0px 0px`
            : `0px 0px ${HISTORY_PAGE_PROXIMITY_PX}px 0px`,
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [input.edge, input.enabled, input.historyVersion, sentinel]);

  return setSentinel;
}
