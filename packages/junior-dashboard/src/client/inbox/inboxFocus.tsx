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
import { useConversationDensity } from "../conversations/conversationDensity";

/**
 * The card under the pointer grows this much; its neighbors less, by how
 * far they are from the pointer. The list's side inset (`DOCK_GUTTER`)
 * follows it.
 */
const DOCK_GROW = 0.07;
/**
 * Compact rows are short and close together, so they grow less: the card
 * in focus reaches about 1.03, and no card covers the gap to the next.
 */
const COMPACT_STRENGTH = 0.4;
/**
 * A card leans toward the pointer by up to this many degrees, so its side
 * under the pointer looks closer, as under a lens.
 */
const TILT_DEG = 3;
const TILT_PERSPECTIVE = "1000px";
const MAGNIFY_STORAGE_KEY = "junior:inbox:magnify";

/**
 * Edit the browser-only choice to magnify the Inbox card under the pointer.
 * Off by default, so people opt in.
 */
export function useInboxMagnify() {
  return useLocalStorage<boolean>(MAGNIFY_STORAGE_KEY, false);
}

/**
 * The list's side inset: at least half of a grown card's extra width, so a
 * grown card never reaches the scroll area's edge. A percent padding reads
 * the scroll area's width, which is wider than any card.
 */
export const DOCK_GUTTER = `max(1.5rem, calc(${(DOCK_GROW / 2) * 100}% + 0.25rem))`;
const RADIUS_CARDS = 2;
/** Where a row may react to the pointer: a mouse, with motion allowed. */
export const DOCK_MEDIA =
  "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
/**
 * How long the pointer holds still before a link preview may open. Cards
 * move for as long as the card transitions in `inboxCardClass` after the
 * pointer stops, so this is longer.
 */
const STILL_MS = 300;

const DOCK_CARD = "[data-dock-list] > li";

/** A card of a dock list, and the key it takes focus under. */
function cardKey(card: HTMLElement): string | undefined {
  return card.dataset["inboxRow"] ?? card.dataset["dockKey"];
}

/**
 * The list whose cards the lens moves for a pointer on `target`. A card can
 * hold its own list, as a pull request holds its asks: the outermost card
 * with a key grows, so the lens moves its list. A stack has no key, so its
 * rows grow by themselves.
 */
function lensListOf(target: EventTarget | null): HTMLElement | undefined {
  if (!(target instanceof Element)) return undefined;
  let list = target.closest<HTMLElement>("[data-dock-list]") ?? undefined;
  let card = list?.closest<HTMLElement>(DOCK_CARD);
  while (card?.parentElement && cardKey(card) !== undefined) {
    // A card's parent is its dock list.
    list = card.parentElement;
    card = list.closest<HTMLElement>(DOCK_CARD);
  }
  return list;
}

type Box = { height: number; left: number; top: number; width: number };

/**
 * A card's box on screen without its own transform, so the lens reads where
 * the card sits, not where it grew to. Its list does not move.
 */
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

/**
 * Where `y` is in the list, in cards: 2 at the center of the third card,
 * 2.5 halfway to the center of the fourth. It moves on without steps, also
 * over the gaps between cards.
 */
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
  /** The pointer has not moved for `STILL_MS`, and no card is moving. */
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

/** Lets the rows of a list read the pointer state from `useInboxFocus`. */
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

/**
 * Hold link previews in the list while the pointer moves, so a pointer
 * that crosses cards, or rests while they still move, opens none. A
 * keyboard never moves the pointer, so focus opens them as before.
 */
export function InboxPreviewGate(props: { children: ReactNode }) {
  const still = useFocusStore((state) => state.still, true);
  return <HoverPreviewGate open={still}>{props.children}</HoverPreviewGate>;
}

/**
 * One driver for an Inbox list's pointer motion. A lens follows the
 * pointer: the card under it and the cards near it grow by how far they
 * are from the pointer, like a dock. Each card grows out from the pointer
 * and leans toward it, so the lens seems to glide over the cards. Spread
 * `handlers` on the scroll area, and wrap the list in `InboxFocusProvider`.
 */
export function useInboxFocus(
  scroller: RefObject<HTMLElement | null>,
  expandedKey: string,
) {
  const [density] = useConversationDensity();
  const [grows] = useInboxMagnify();
  const strength = density === "compact" ? COMPACT_STRENGTH : 1;
  const [store] = useState(createFocusStore);
  const lens = useRef<{ x: number; y: number }>(undefined);
  const frame = useRef<number>(undefined);
  const stillTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastPoint = useRef("");
  const scaled = useRef(new Set<HTMLElement>());

  const unscale = useCallback((card: HTMLElement) => {
    // The origin stays, so the card shrinks back from where it grew.
    card.style.transform = "";
    card.style.willChange = "";
    scaled.current.delete(card);
  }, []);

  // Grow the cards near the lens in its list. An open card stays still.
  const applyLens = useCallback(() => {
    frame.current = undefined;
    const area = scroller.current;
    const point = lens.current;
    // The cards move under a still pointer as the list scrolls, so the
    // lens asks what is under the pointer now.
    const list =
      grows && point
        ? lensListOf(document.elementFromPoint(point.x, point.y))
        : undefined;
    // A folded stack hides its rows past the fold. They take no room, so
    // they have no place in the lens.
    const cards = list
      ? [...list.children].filter(
          (child): child is HTMLElement =>
            child instanceof HTMLLIElement && child.offsetParent !== null,
        )
      : [];
    for (const card of scaled.current) if (!cards.includes(card)) unscale(card);
    if (!area || !list || !point || cards.length === 0) return;
    // Read every box before the first write, so the frame lays out once.
    const at = list.getBoundingClientRect();
    const boxes = cards.map((card) => layoutBox(card, list, at));
    const view = area.getBoundingClientRect();
    const viewLeft = view.left + area.clientLeft;
    const viewRight = viewLeft + area.clientWidth;
    const position = lensIndex(point.y, boxes);
    for (const [index, card] of cards.entries()) {
      const box = boxes[index]!;
      // A stack is no card: it stays still, so it never covers its
      // neighbors.
      const grow =
        cardKey(card) !== undefined && card.dataset["expanded"] === undefined
          ? dockFalloff(Math.abs(index - position), RADIUS_CARDS)
          : 0;
      if (grow === 0) {
        if (scaled.current.has(card)) unscale(card);
        continue;
      }
      // Cards far from the pointer stretch a little more in height than in
      // width, so the list reads as one surface under a lens.
      const extra = DOCK_GROW * strength * grow;
      const x = 1 + extra * (0.7 + 0.3 * grow);
      const y = 1 + extra;
      // The point under the pointer stays put, as under a lens. Each side
      // grows only as far as the inset beside it, so no card reaches the
      // scroll area's edge.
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
      // How far the pointer is from the card's center, from -1 to 1.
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
  // A card that opens or closes, or a density change, moves the lens again.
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
      // The browser also sends a move when the page scrolls or moves under
      // a still pointer. Only the reader's own moves count as motion.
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
    /** Pass to `InboxFocusProvider` around the list. */
    focus: store,
    handlers: { onPointerLeave: clear, onPointerMove, onScroll: schedule },
  };
}

/** What takes Esc before the open row: menus, dialogs and popovers. */
const ESCAPE_OWNERS =
  "[data-dashboard-modal], [data-escape-owner], [role='dialog'], [role='menu'], [role='listbox']";

/**
 * Collapse the open row on a click outside it, in empty list or page
 * space, or on Esc. A click on a control, another row, a menu, a popover
 * or a toast is that control's, and Esc in a text box stays there.
 */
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
      // A drag that selects text is not a click.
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
