import {
  useCallback,
  useEffect,
  useState,
  type FocusEvent,
  type PointerEvent,
} from "react";

import type { ThreadSection } from "./threadSections";

export type HeldOrder = { ids: string[]; key: string; label: string }[];

export function sectionOrder(sections: ThreadSection[]): HeldOrder {
  return sections.map((section) => ({
    ids: section.conversations.map((conversation) => conversation.id),
    key: section.key,
    label: section.label,
  }));
}

export function holdSectionOrder(
  held: HeldOrder,
  latest: ThreadSection[],
): { pending: number; sections: ThreadSection[] } {
  const latestRows = latest.flatMap((section) =>
    section.conversations.map((conversation) => ({ conversation, section })),
  );
  const byId = new Map(
    latestRows.map((row) => [row.conversation.id, row.conversation] as const),
  );
  const heldIds = new Set(held.flatMap((section) => section.ids));
  let lastHeld = -1;
  for (const [index, row] of latestRows.entries()) {
    if (heldIds.has(row.conversation.id)) lastHeld = index;
  }
  const sections: ThreadSection[] = held.map((section) => ({
    conversations: section.ids.flatMap((id) => byId.get(id) ?? []),
    key: section.key,
    label: section.label,
  }));
  for (const { conversation, section } of latestRows.slice(lastHeld + 1)) {
    const target = sections.find((item) => item.key === section.key);
    if (target) target.conversations.push(conversation);
    else sections.push({ ...section, conversations: [conversation] });
  }
  const shown = new Map<string, { index: number; key: string }>();
  for (const section of sections) {
    for (const [index, conversation] of section.conversations.entries()) {
      shown.set(conversation.id, { index, key: section.key });
    }
  }
  let pending = 0;
  for (const section of latest) {
    const kept = section.conversations.flatMap((conversation) => {
      const place = shown.get(conversation.id);
      return place?.key === section.key ? [place.index] : [];
    });
    pending += section.conversations.length - longestIncreasingRun(kept);
  }
  return {
    pending,
    sections: sections.filter((section) => section.conversations.length > 0),
  };
}

function longestIncreasingRun(values: number[]): number {
  const tails: number[] = [];
  for (const value of values) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle]! < value) low = middle + 1;
      else high = middle;
    }
    tails[low] = value;
  }
  return tails.length;
}

type Hold = { following: boolean; order: HeldOrder };

export function useHeldListOrder(
  sections: ThreadSection[],
  options: {
    settled: boolean;
  },
) {
  const [hold, setHold] = useState<Hold | null>(null);
  const [pointerInside, setPointerInside] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const holding = options.settled && (pointerInside || focusInside);
  if (holding && !hold) {
    setHold({ following: false, order: sectionOrder(sections) });
  }
  if (!holding && hold) setHold(null);

  const view =
    hold && !hold.following
      ? holdSectionOrder(hold.order, sections)
      : { pending: 0, sections };

  useEffect(() => {
    if (focusInside && document.activeElement === document.body) {
      setFocusInside(false);
    }
  }, [focusInside, view.pending]);

  const applyPending = useCallback(
    () =>
      setHold((current) =>
        current ? { following: false, order: sectionOrder(sections) } : current,
      ),
    [sections],
  );
  const releaseHold = useCallback(
    () =>
      setHold((current) =>
        current ? { following: true, order: current.order } : current,
      ),
    [],
  );
  const holdProps = {
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setFocusInside(false);
      }
    },
    onFocus: () => setFocusInside(true),
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") setPointerInside(true);
    },
    onPointerLeave: () => setPointerInside(false),
  };
  return {
    applyPending,
    holdProps,
    pending: view.pending,
    releaseHold,
    sections: view.sections,
  };
}
