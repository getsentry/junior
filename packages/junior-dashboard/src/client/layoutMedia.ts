import { useState, useSyncExternalStore } from "react";

import { SPLIT_VIEWPORT_QUERY } from "../splitViewport";

const DESKTOP_LAYOUT_QUERIES = [
  "(width >= 48rem) and ((width >= 64rem) or (height >= 30rem))",
  SPLIT_VIEWPORT_QUERY,
];

export function isDesktopLayout(): boolean {
  return DESKTOP_LAYOUT_QUERIES.some(
    (query) => window.matchMedia(query).matches,
  );
}

export function isMobileLayout(): boolean {
  return !isDesktopLayout();
}

export function subscribeToLayout(onChange: () => void): () => void {
  const media = DESKTOP_LAYOUT_QUERIES.map((query) => window.matchMedia(query));
  for (const list of media) list.addEventListener("change", onChange);
  return () => {
    for (const list of media) list.removeEventListener("change", onChange);
  };
}

export function useMobileLayout(): boolean {
  return useSyncExternalStore(subscribeToLayout, isMobileLayout, () => false);
}

export function useMobileLayoutWhileOpen(open: boolean): boolean {
  const mobile = useMobileLayout();
  const [openedMobile, setOpenedMobile] = useState(mobile);
  if (!open && openedMobile !== mobile) setOpenedMobile(mobile);
  return open ? openedMobile : mobile;
}
