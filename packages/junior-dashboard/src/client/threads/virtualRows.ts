import {
  defaultRangeExtractor,
  measureElement,
  useVirtualizer,
  type Range,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Key,
  type RefObject,
} from "react";

import { scrollRootFor } from "./transcriptScrollRoot";

const OVERSCAN_ROWS = 10;

export function useVirtualRows(input: {
  count: number;
  defaultSize: (sizeClass: string) => number;
  gap?: number;
  getItemKey: (index: number) => Key;
  keptIndexes: readonly (number | undefined)[];
  listRef: RefObject<HTMLElement | null>;
  sizeClass: (index: number) => string;
}) {
  const { listRef } = input;
  const sizes = useRef(new Map<string, { count: number; total: number }>());
  const rowSizes = useRef(new Map<Key, { size: number; sizeClass: string }>());
  const estimates = useRef(new Map<Key, number>());
  const rowInput = useRef(input);
  rowInput.current = input;
  const estimateSize = useCallback((index: number) => {
    const key = rowInput.current.getItemKey(index);
    const row = rowSizes.current.get(key);
    if (row) return row.size;
    const current = estimates.current.get(key);
    if (current !== undefined) return current;
    const sizeClass = rowInput.current.sizeClass(index);
    const measured = sizes.current.get(sizeClass);
    const estimate = measured?.count
      ? measured.total / measured.count
      : rowInput.current.defaultSize(sizeClass);
    estimates.current.set(key, estimate);
    return estimate;
  }, []);
  const recordSize = (key: Key, sizeClass: string, size: number) => {
    const previous = rowSizes.current.get(key);
    if (previous) {
      const total = sizes.current.get(previous.sizeClass)!;
      total.count -= 1;
      total.total -= previous.size;
    }
    rowSizes.current.set(key, { size, sizeClass });
    const total = sizes.current.get(sizeClass) ?? { count: 0, total: 0 };
    total.count += 1;
    total.total += size;
    sizes.current.set(sizeClass, total);
  };
  const instance = useRef<Virtualizer<Element, HTMLElement>>(null);
  const placement = useRef<{
    getItemKey: (index: number) => Key;
    scrollOffset?: number | null;
  }>(null);
  const scrollOffset = instance.current?.scrollOffset;
  if (!placement.current || placement.current.scrollOffset !== scrollOffset) {
    estimates.current.clear();
    placement.current = {
      getItemKey: (index) => rowInput.current.getItemKey(index),
      scrollOffset,
    };
  }
  const [scrollMargin, setScrollMargin] = useState(0);
  const keptKey = input.keptIndexes
    .filter((index) => index !== undefined && index >= 0 && index < input.count)
    .join(",");
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      if (keptKey) {
        for (const index of keptKey.split(",")) indexes.add(Number(index));
      }
      return [...indexes].sort((left, right) => left - right);
    },
    [keptKey],
  );
  const measureScrollMargin = useCallback(() => {
    const list = listRef.current;
    const root = scrollRootFor(list);
    if (!list || !(root instanceof Element)) return;
    const margin =
      list.getBoundingClientRect().top -
      root.getBoundingClientRect().top +
      root.scrollTop;
    setScrollMargin((current) =>
      Math.abs(margin - current) >= 1 ? margin : current,
    );
  }, [listRef]);
  useLayoutEffect(measureScrollMargin, [measureScrollMargin]);
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer<Element, HTMLElement>({
    count: input.count,
    estimateSize,
    gap: input.gap,
    getItemKey: placement.current.getItemKey,
    measureElement: (element, entry, instance) => {
      const size = measureElement(element, entry, instance);
      const index = instance.indexFromElement(element);
      recordSize(
        rowInput.current.getItemKey(index),
        rowInput.current.sizeClass(index),
        size,
      );
      return size;
    },
    initialRect:
      typeof window === "undefined" ? { height: 1_000, width: 0 } : undefined,
    getScrollElement: () => {
      const root = scrollRootFor(listRef.current);
      return root instanceof Element ? root : null;
    },
    onChange: measureScrollMargin,
    overscan: OVERSCAN_ROWS,
    rangeExtractor,
    scrollMargin,
    scrollToFn: () => {},
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  instance.current = virtualizer;
  return virtualizer;
}
