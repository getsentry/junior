import { useState, useSyncExternalStore } from "react";

import { SPLIT_VIEWPORT_QUERY } from "../splitViewport";

export const DESKTOP_LAYOUT_QUERY = `(width >= 48rem) and ((width >= 64rem) or (height >= 30rem)), ${SPLIT_VIEWPORT_QUERY}`;

export function isMobileLayout(): boolean {
  return !window.matchMedia(DESKTOP_LAYOUT_QUERY).matches;
}

function subscribeToLayout(onChange: () => void) {
  const media = window.matchMedia(DESKTOP_LAYOUT_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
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
