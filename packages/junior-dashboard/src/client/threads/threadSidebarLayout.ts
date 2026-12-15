import { useState, useSyncExternalStore } from "react";
import type { PanelSize, RemSize } from "../components/ui/resizable";
import { DESKTOP_LAYOUT_QUERY } from "../layoutMedia";

import { hasPanelSpace, useDetailsPanel } from "../components/DetailsPanel";

const OPEN_KEY = "junior:conversation:sidebar-open";
const DETAILS_OPEN_KEY = "junior:conversation:details-open";
const DETAILS_WIDTH_KEY = "junior:conversation:details-width-rem";

export const PANE_WIDTH = { default: 18, max: 30, min: 13 } as const;
const PANE_WIDTH_KEY = "junior:pane-width-rem";

export const SIDE_PANEL_WIDTHS = {
  details: {
    default: { max: 50, min: 25, share: 0.35 },
    key: DETAILS_WIDTH_KEY,
    max: 60,
    min: 20,
  },
  preview: {
    default: { max: 90, min: 30, share: 0.6 },
    key: "junior:conversation:preview-width-rem",
    max: 120,
    min: 20,
  },
} as const;

export type SidePanelWidthKind = keyof typeof SIDE_PANEL_WIDTHS;

type WidthLimits = { default: number; max: number; min: number };

export function useThreadSidebarOpen() {
  const [open, setOpen] = useState(() => readStorage(OPEN_KEY) !== "false");

  function updateOpen(next: boolean) {
    setOpen(next);
    writeStorage(OPEN_KEY, String(next));
  }

  return [open, updateOpen] as const;
}

export function readDetailsOpen(): boolean | undefined {
  const value = readStorage(DETAILS_OPEN_KEY);
  return value === null ? undefined : value === "true";
}

export function saveDetailsOpen(open: boolean) {
  if (hasPanelSpace()) writeStorage(DETAILS_OPEN_KEY, String(open));
}

export function readPaneWidth(): number {
  return parseFloat(readWidth(PANE_WIDTH_KEY, PANE_WIDTH));
}

export function savePaneWidth(px: number) {
  writeWidth(PANE_WIDTH_KEY, px);
}

export function readSidePanelWidth(
  kind: SidePanelWidthKind,
  columnPx: number,
): PanelSize {
  const width = SIDE_PANEL_WIDTHS[kind];
  const saved = readSavedWidth(width.key);
  if (saved !== undefined) return clampRem(saved, width);
  if (columnPx <= 0) return `${width.default.share * 100}%`;
  return defaultSidePanelWidth(kind, columnPx / rootFontPx());
}

export function defaultSidePanelWidth(
  kind: SidePanelWidthKind,
  columnRem: number,
): RemSize {
  const { default: limits } = SIDE_PANEL_WIDTHS[kind];
  return clampRem(columnRem * limits.share, limits);
}

export function saveSidePanelWidth(kind: SidePanelWidthKind, px: number) {
  writeWidth(SIDE_PANEL_WIDTHS[kind].key, px);
}

function readWidth(key: string, limits: WidthLimits): RemSize {
  return clampRem(readSavedWidth(key) ?? limits.default, limits);
}

function readSavedWidth(key: string): number | undefined {
  const saved = Number(readStorage(key));
  return Number.isFinite(saved) && saved > 0 ? saved : undefined;
}

function clampRem(rem: number, limits: { max: number; min: number }): RemSize {
  return `${Math.min(limits.max, Math.max(limits.min, rem))}rem`;
}

function rootFontPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize);
}

function writeWidth(key: string, px: number) {
  writeStorage(key, String(Math.round(px) / rootFontPx()));
}

export function useSidebarFits(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(DESKTOP_LAYOUT_QUERY);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(DESKTOP_LAYOUT_QUERY).matches,
    () => false,
  );
}

const DETAILS_DEFAULT_OPEN_QUERY = "(min-width: 90rem)";

export function useDetailsStartOpen(): boolean {
  const defaultOpen = useDetailsDefaultOpen();
  const panelFits = useDetailsPanel();
  const [saved] = useState(readDetailsOpen);
  return saved === undefined ? defaultOpen : saved && panelFits;
}

function useDetailsDefaultOpen(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(DETAILS_DEFAULT_OPEN_QUERY);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(DETAILS_DEFAULT_OPEN_QUERY).matches,
    () => false,
  );
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {}
}
