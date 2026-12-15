import { useLocalStorage } from "@uidotdev/usehooks";
import { useSyncExternalStore } from "react";

const SCROLLER_STORAGE_KEY = "junior:transcript:scroller";

export type TranscriptScroller = "scrollbar" | "outline";

export function useTranscriptScroller() {
  return useLocalStorage<TranscriptScroller>(SCROLLER_STORAGE_KEY, "scrollbar");
}

export function useScrollsWithOutline(): boolean {
  return useSyncExternalStore(
    subscribeToStorage,
    scrollsWithOutline,
    () => false,
  );
}

function subscribeToStorage(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function scrollsWithOutline(): boolean {
  try {
    const stored = window.localStorage.getItem(SCROLLER_STORAGE_KEY);
    return stored !== null && JSON.parse(stored) === "outline";
  } catch {
    return false;
  }
}
