import { useState, useSyncExternalStore } from "react";

export const DESKTOP_LAYOUT_QUERY =
  "(width >= 48rem) and ((width >= 64rem) or (height >= 30rem))";

export const MOBILE_LAYOUT_QUERY =
  "(width < 48rem) or ((width < 64rem) and (height < 30rem))";

function subscribeToMobileLayout(onChange: () => void) {
  const media = window.matchMedia(MOBILE_LAYOUT_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useMobileLayout(): boolean {
  return useSyncExternalStore(
    subscribeToMobileLayout,
    () => window.matchMedia(MOBILE_LAYOUT_QUERY).matches,
    () => false,
  );
}

export function useMobileLayoutWhileOpen(open: boolean): boolean {
  const mobile = useMobileLayout();
  const [openedMobile, setOpenedMobile] = useState(mobile);
  if (!open && openedMobile !== mobile) setOpenedMobile(mobile);
  return open ? openedMobile : mobile;
}
