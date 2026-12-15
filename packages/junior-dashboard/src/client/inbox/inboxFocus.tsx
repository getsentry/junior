import {
  createContext,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocalStorage } from "@uidotdev/usehooks";

import { dockFalloff } from "@dashboard/lib/dock";
import { HoverPreviewGate } from "../components/ui/hover-preview";
import { useThreadDensity } from "../threads/threadDensity";

const DOCK_GROW = 0.07;
const COMPACT_STRENGTH = 0.4;
const TILT_DEG = 3;
const TILT_PERSPECTIVE = "1000px";
const MAGNIFY_STORAGE_KEY = "junior:inbox:magnify";

export function useInboxMagnify() {
  return useLocalStorage<boolean>(MAGNIFY_STORAGE_KEY, false);
}

export const DOCK_GUTTER = `max(1.5rem, calc(${(DOCK_GROW / 2) * 100}% + 0.25rem))`;
const RADIUS_CARDS = 2;
export const DOCK_MEDIA =
  "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
const STILL_MS = 300;

const DOCK_CARD = "[data-dock-list] > li";

function cardKey(card: HTMLElement): string | undefined {
  return card.dataset["inboxRow"] ?? card.dataset["dockKey"];
}

function lensListOf(target: EventTarget | null): HTMLElement | undefined {
  if (!(target instanceof Element)) return undefined;
  let list = target.closest<HTMLElement>("[data-dock-list]") ?? undefined;
  let card = list?.closest<HTMLElement>(DOCK_CARD);
  while (card?.parentElement && cardKey(card) !== undefined) {
    list = card.parentElement;
    card = list.closest<HTMLElement>(DOCK_CARD);
  }
  return list;
}

type Box = { height: number; left: number; top: number; width: number };

function layoutBox(card: HTMLElement, list: HTMLElement, at: DOMRect): Box {
  const inList = card.offsetParent === list;
  return {
    height: card.offsetHeight,
    left:
      at.left + (inList ? list.clientLeft : -list.offsetLeft) + card.offsetLeft,
    top: at.top + (inList ? list.clientTop : -list.offsetTop) + card.offsetTop,
    width: card.offsetWidth,
  };
}

function lensIndex(y: number, boxes: readonly Box[]): number {
  const center = (box: Box) => box.top + box.height / 2;
  const first = boxes[0]!;
  if (y <= center(first))
    return (y - center(first)) / Math.max(1, first.height);
  for (let index = 0; index < boxes.length - 1; index++) {
    const from = center(boxes[index]!);
    const to = center(boxes[index + 1]!);
    if (y < to) return index + (y - from) / Math.max(1, to - from);
  }
  const last = boxes.at(-1)!;
  return boxes.length - 1 + (y - center(last)) / Math.max(1, last.height);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

type FocusState = {
  still: boolean;
};

function createFocusStore() {
  let state: FocusState = { still: true };
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    update(next: FocusState) {
      if (next.still === state.still) return;
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

type FocusStore = ReturnType<typeof createFocusStore>;

const FocusContext = createContext<FocusStore | undefined>(undefined);

export function InboxFocusProvider(props: {
  children: ReactNode;
  focus: FocusStore;
}) {
  return <FocusContext value={props.focus}>{props.children}</FocusContext>;
}

function useFocusStore<T>(read: (state: FocusState) => T, fallback: T): T {
  const store = useContext(FocusContext);
  return useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        store ? store.subscribe(onChange) : () => undefined,
      [store],
    ),
    () => (store ? read(store.read()) : fallback),
    () => fallback,
  );
}

export function InboxPreviewGate(props: { children: ReactNode }) {
  const still = useFocusStore((state) => state.still, true);
  return <HoverPreviewGate open={still}>{props.children}</HoverPreviewGate>;
}

export function useInboxFocus(
  scroller: RefObject<HTMLElement | null>,
  expandedKey: string,
) {
  const [density] = useThreadDensity();
  const [grows] = useInboxMagnify();
  const strength = density === "compact" ? COMPACT_STRENGTH : 1;
  const [store] = useState(createFocusStore);
  const lens = useRef<{ x: number; y: number }>(undefined);
  const frame = useRef<number>(undefined);
  const stillTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastPoint = useRef("");
  const scaled = useRef(new Set<HTMLElement>());

  const unscale = useCallback((card: HTMLElement) => {
    card.style.transform = "";
    card.style.willChange = "";
    scaled.current.delete(card);
  }, []);

  const applyLens = useCallback(() => {
    frame.current = undefined;
    const area = scroller.current;
    const point = lens.current;
    const list =
      grows && point
        ? lensListOf(document.elementFromPoint(point.x, point.y))
        : undefined;
    const cards = list
      ? [...list.children].filter(
          (child): child is HTMLElement =>
            child instanceof HTMLLIElement && child.offsetParent !== null,
        )
      : [];
    for (const card of scaled.current) if (!cards.includes(card)) unscale(card);
    if (!area || !list || !point || cards.length === 0) return;
    const at = list.getBoundingClientRect();
    const boxes = cards.map((card) => layoutBox(card, list, at));
    const view = area.getBoundingClientRect();
    const viewLeft = view.left + area.clientLeft;
    const viewRight = viewLeft + area.clientWidth;
    const position = lensIndex(point.y, boxes);
    for (const [index, card] of cards.entries()) {
      const box = boxes[index]!;
      const grow =
        cardKey(card) !== undefined && card.dataset["expanded"] === undefined
          ? dockFalloff(Math.abs(index - position), RADIUS_CARDS)
          : 0;
      if (grow === 0) {
        if (scaled.current.has(card)) unscale(card);
        continue;
      }
      const extra = DOCK_GROW * strength * grow;
      const x = 1 + extra * (0.7 + 0.3 * grow);
      const y = 1 + extra;
      const room = (side: number) => Math.max(0, side) / (x - 1);
      const minX = box.width - room(viewRight - box.left - box.width);
      const maxX = room(box.left - viewLeft);
      const originX =
        minX <= maxX
          ? clamp(
              point.x - box.left,
              Math.max(0, minX),
              Math.min(box.width, maxX),
            )
          : box.width / 2;
      const originY = clamp(point.y - box.top, 0, box.height);
      const leanX =
        clamp((point.x - box.left) / box.width - 0.5, -0.5, 0.5) * 2;
      const leanY =
        clamp((point.y - box.top) / box.height - 0.5, -0.5, 0.5) * 2;
      const tilt = TILT_DEG * strength * grow;
      card.style.transformOrigin = `${originX.toFixed(1)}px ${originY.toFixed(1)}px`;
      card.style.transform = `perspective(${TILT_PERSPECTIVE}) rotateX(${(leanY * tilt).toFixed(3)}deg) rotateY(${(-leanX * tilt).toFixed(3)}deg) scale(${x.toFixed(4)}, ${y.toFixed(4)})`;
      card.style.willChange = "transform";
      scaled.current.add(card);
    }
  }, [grows, scroller, strength, unscale]);

  const schedule = useCallback(() => {
    frame.current ??= requestAnimationFrame(applyLens);
  }, [applyLens]);
  useEffect(schedule, [schedule, expandedKey]);

  const setStill = useCallback(
    (still: boolean) => store.update({ still }),
    [store],
  );

  const clear = useCallback(() => {
    clearTimeout(stillTimer.current);
    lastPoint.current = "";
    setStill(true);
    lens.current = undefined;
    schedule();
  }, [schedule, setStill]);
  useEffect(
    () => () => {
      clearTimeout(stillTimer.current);
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "mouse") return;
      if (!window.matchMedia(DOCK_MEDIA).matches) return clear();
      lens.current = { x: event.clientX, y: event.clientY };
      schedule();
      const point = `${event.clientX},${event.clientY}`;
      if (point === lastPoint.current) return;
      lastPoint.current = point;
      setStill(false);
      clearTimeout(stillTimer.current);
      stillTimer.current = setTimeout(() => setStill(true), STILL_MS);
    },
    [clear, schedule, setStill],
  );

  return {
    focus: store,
    handlers: { onPointerLeave: clear, onPointerMove, onScroll: schedule },
  };
}

const ESCAPE_OWNERS =
  "[data-dashboard-modal], [data-escape-owner], [role='dialog'], [role='menu'], [role='listbox']";

export function useCollapseOutside(expandedKey: string, collapse: () => void) {
  const collapseRef = useRef(collapse);
  collapseRef.current = collapse;
  useEffect(() => {
    if (!expandedKey) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.isConnected) return;
      if (
        target.closest(
          `li[data-inbox-row], a, button, input, textarea, select, label, [contenteditable='true'], [data-sonner-toaster], ${ESCAPE_OWNERS}`,
        )
      )
        return;
      if (window.getSelection()?.toString()) return;
      collapseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [data-escape-scope]",
        ) ||
        document.querySelector(ESCAPE_OWNERS)
      )
        return;
      event.preventDefault();
      collapseRef.current();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [expandedKey]);
}
