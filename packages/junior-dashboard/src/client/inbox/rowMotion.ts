import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

const HEIGHT_MS = 200;
const HEIGHT_EASE = "cubic-bezier(0.2, 0, 0, 1)";

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useAnimatedHeight(
  ref: RefObject<HTMLElement | null>,
  layout: string,
) {
  const shown = useRef<number>(undefined);
  const layoutRef = useRef(layout);
  const run = useRef<Animation>(undefined);
  useEffect(() => {
    const card = ref.current;
    if (!card) return;
    const observer = new ResizeObserver(() => {
      shown.current = card.offsetHeight;
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, [ref]);
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card || layoutRef.current === layout) return;
    layoutRef.current = layout;
    const from = shown.current;
    run.current?.cancel();
    const to = card.offsetHeight;
    if (from === undefined || Math.abs(from - to) < 1 || reducedMotion())
      return;
    card.style.overflow = "clip";
    const animation = card.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      { duration: HEIGHT_MS, easing: HEIGHT_EASE },
    );
    const done = () => {
      if (run.current === animation) card.style.overflow = "";
    };
    animation.onfinish = done;
    animation.oncancel = done;
    run.current = animation;
  }, [ref, layout]);
}

const SHEET_CLOSE_LIMIT_MS = 600;

function sheetGone(sheet: Element | null): Promise<void> {
  if (!sheet || reducedMotion()) return Promise.resolve();
  const start = performance.now();
  return new Promise((resolve) => {
    const check = () => {
      if (
        !sheet.isConnected ||
        performance.now() - start > SHEET_CLOSE_LIMIT_MS
      ) {
        resolve();
      } else {
        requestAnimationFrame(check);
      }
    };
    requestAnimationFrame(check);
  });
}

function leaveCard(card: HTMLElement): Promise<void> {
  if (reducedMotion()) return Promise.resolve();
  const gap = parseFloat(getComputedStyle(card.parentElement ?? card).rowGap);
  card.style.overflow = "clip";
  card.style.pointerEvents = "none";
  const run = card.animate(
    [
      { height: `${card.offsetHeight}px`, marginBottom: "0px", opacity: 1 },
      {
        height: "0px",
        marginBottom: `${-(Number.isFinite(gap) ? gap : 0)}px`,
        opacity: 0,
      },
    ],
    { duration: HEIGHT_MS, easing: HEIGHT_EASE, fill: "forwards" },
  );
  return run.finished.then(
    () => undefined,
    () => undefined,
  );
}

function restoreCard(card: HTMLElement): void {
  for (const run of card.getAnimations()) run.cancel();
  card.style.overflow = "";
  card.style.pointerEvents = "";
}

function listRows(scroller: HTMLElement): HTMLElement[] {
  return [
    ...scroller.querySelectorAll<HTMLElement>(
      "[data-dock-list] > li[data-inbox-row]",
    ),
  ].filter((row) => !row.parentElement?.closest("li[data-inbox-row]"));
}

export function useLeaveRow(
  scroller: RefObject<HTMLElement | null>,
  expandedKey: string,
  setExpandedKey: (key: string) => void,
  advance = true,
) {
  const expanded = useRef(expandedKey);
  expanded.current = expandedKey;
  return (
    key: string,
    release: () => void,
    passing: ReadonlySet<string> = new Set(),
  ): string | undefined => {
    const area = scroller.current;
    const rows = area ? listRows(area) : [];
    const at = rows.findIndex((row) => row.dataset["inboxRow"] === key);
    const whole = area?.querySelector<HTMLElement>(
      `li[data-inbox-stack="${CSS.escape(key)}"]`,
    );
    const card = rows[at] ?? whole;
    if (!card) {
      release();
      return undefined;
    }
    const inside = rows.filter((row) => whole?.contains(row));
    const first = whole ? rows.indexOf(inside[0]!) : at;
    const last = whole ? rows.indexOf(inside.at(-1)!) : at;
    const leaving = (row: HTMLElement) =>
      row.dataset["inboxRow"] === key || inside.includes(row);
    const stays = (row: HTMLElement) =>
      !leaving(row) && !passing.has(row.dataset["inboxRow"] ?? "");
    const stack = whole ? undefined : card.closest("[data-inbox-stack]");
    const near = (row: HTMLElement) => stays(row) && !!stack?.contains(row);
    const after = rows.slice(last + 1);
    const before = rows.slice(0, Math.max(first, 0)).reverse();
    const next =
      (
        after.find(near) ??
        before.find(near) ??
        after.find(stays) ??
        before.find(stays)
      )?.dataset["inboxRow"] ?? "";
    const wasOpen = rows.find(
      (row) => row.dataset["inboxRow"] === expanded.current,
    );
    const opened =
      wasOpen && leaving(wasOpen) ? (advance ? next : "") : undefined;
    const sheet =
      opened === ""
        ? document.querySelector(
            `[data-inbox-sheet="${CSS.escape(expanded.current)}"]`,
          )
        : null;
    if (opened !== undefined) setExpandedKey(opened);
    void sheetGone(sheet)
      .then(() => leaveCard(card))
      .then(() => {
        flushSync(release);
        if (card.isConnected) restoreCard(card);
      });
    return opened;
  };
}

export function useLeaveCard(
  scroller: RefObject<HTMLElement | null>,
  leaveRow: ReturnType<typeof useLeaveRow>,
) {
  return (
    key: string,
    itemId: string,
    release: () => void,
  ): string | undefined => {
    const area = scroller.current;
    const row = area
      ? listRows(area).find(
          (candidate) => candidate.dataset["inboxRow"] === key,
        )
      : undefined;
    const sheet = row
      ? document.querySelector(`[data-inbox-sheet="${CSS.escape(key)}"]`)
      : null;
    const cards = row
      ? [...(sheet ?? row).querySelectorAll<HTMLElement>("[data-inbox-card]")]
      : [];
    const at = cards.findIndex((card) => card.dataset["inboxCard"] === itemId);
    const card = cards[at];
    if (row && cards.length === 0) return leaveRow(key, release);
    if (!card) {
      release();
      return undefined;
    }
    if (cards.length === 1) return leaveRow(key, release);
    const next = cards[at + 1] ?? cards[at - 1];
    void leaveCard(card).then(() => {
      flushSync(release);
      if (card.isConnected) return restoreCard(card);
      next?.focus({ preventScroll: true });
      next?.scrollIntoView({ block: "nearest" });
    });
    return undefined;
  };
}

export function showReturnedRow(
  scroller: HTMLElement,
  key: string,
  frames = 10,
) {
  const row = scroller.querySelector(
    `li[data-inbox-row="${CSS.escape(key)}"], li[data-inbox-stack="${CSS.escape(key)}"]`,
  );
  if (!row) {
    if (frames > 0) {
      requestAnimationFrame(() => showReturnedRow(scroller, key, frames - 1));
    }
    return;
  }
  const area = scroller.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  const near =
    box.bottom > area.top - area.height && box.top < area.bottom + area.height;
  if (near) {
    row.scrollIntoView({
      behavior: reducedMotion() ? "auto" : "smooth",
      block: "nearest",
    });
  }
}

const READER_INPUT = ["keydown", "pointerdown", "touchstart", "wheel"] as const;

export function holdRowCentered(scroller: HTMLElement, row: Element) {
  const observer = new ResizeObserver(() => {
    if (row.isConnected) row.scrollIntoView({ block: "center" });
    else release();
  });
  const release = () => {
    observer.disconnect();
    for (const type of READER_INPUT) {
      window.removeEventListener(type, release, true);
    }
  };
  row.scrollIntoView({ block: "center" });
  for (const child of scroller.children) observer.observe(child);
  for (const type of READER_INPUT) {
    window.addEventListener(type, release, { capture: true, passive: true });
  }
  return release;
}
