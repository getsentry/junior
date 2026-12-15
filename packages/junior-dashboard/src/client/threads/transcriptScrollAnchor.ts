const SCROLL_ANCHOR_ATTRIBUTE = "data-scroll-anchor";

export type ScrollAnchor = {
  element: HTMLElement;
  key: string;
  offset: number;
};

type VerticalBounds = { bottom: number; top: number };

export function scrollAnchorIndex(
  count: number,
  rowAt: (index: number) => VerticalBounds,
  viewport: VerticalBounds,
): number | null {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rowAt(middle).bottom <= viewport.top) low = middle + 1;
    else high = middle;
  }
  if (low >= count) return null;
  if (rowAt(low).top >= viewport.top) return low;
  if (low + 1 < count && rowAt(low + 1).top < viewport.bottom) return low + 1;
  return low;
}

export function captureScrollAnchor(
  content: HTMLElement,
  viewport: VerticalBounds,
): ScrollAnchor | null {
  const rows = content.querySelectorAll<HTMLElement>(
    `[${SCROLL_ANCHOR_ATTRIBUTE}]`,
  );
  const bounds = new Map<number, DOMRect>();
  const rowAt = (index: number) => {
    let rect = bounds.get(index);
    if (!rect) {
      rect = rows[index]!.getBoundingClientRect();
      bounds.set(index, rect);
    }
    return rect;
  };
  const index = scrollAnchorIndex(rows.length, rowAt, viewport);
  if (index === null) return null;
  const element = rows[index]!;
  return {
    element,
    key: element.getAttribute(SCROLL_ANCHOR_ATTRIBUTE) ?? "",
    offset: rowAt(index).top - viewport.top,
  };
}

export function captureRowAnchor(
  row: Element,
  viewport: VerticalBounds,
): ScrollAnchor | null {
  const element =
    row.closest<HTMLElement>(`[${SCROLL_ANCHOR_ATTRIBUTE}]`) ??
    row.querySelector<HTMLElement>(`[${SCROLL_ANCHOR_ATTRIBUTE}]`);
  if (!element) return null;
  return {
    element,
    key: element.getAttribute(SCROLL_ANCHOR_ATTRIBUTE) ?? "",
    offset: element.getBoundingClientRect().top - viewport.top,
  };
}

export function scrollAnchorShift(
  content: HTMLElement,
  viewport: VerticalBounds,
  anchor: ScrollAnchor,
): number | null {
  const element = anchor.element.isConnected
    ? anchor.element
    : findAnchorRow(content, anchor.key);
  if (!element) return null;
  return element.getBoundingClientRect().top - viewport.top - anchor.offset;
}

function findAnchorRow(content: HTMLElement, key: string): HTMLElement | null {
  for (const row of content.querySelectorAll<HTMLElement>(
    `[${SCROLL_ANCHOR_ATTRIBUTE}]`,
  )) {
    if (row.getAttribute(SCROLL_ANCHOR_ATTRIBUTE) === key) return row;
  }
  return null;
}
