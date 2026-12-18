import { useEffect, useState, type CSSProperties } from "react";

import { DESKTOP_LAYOUT_QUERY } from "./layoutMedia";
import {
  isEditableElement,
  mobileViewportMetrics,
  nextRestingLayoutHeight,
  type MobileViewportMetrics,
} from "./mobileViewport";

export function keyboardBandStyle(
  band: MobileViewportMetrics | undefined,
  contentHeightPx?: number,
): CSSProperties | undefined {
  if (!band) return undefined;
  const height = `${band.heightPx}px`;
  if (contentHeightPx === undefined) {
    return {
      bottom: "auto",
      height,
      maxHeight: height,
      top: `${band.offsetTopPx}px`,
    };
  }
  const lift = Math.min(contentHeightPx, band.heightPx);
  return {
    bottom: "auto",
    maxHeight: height,
    top: `${band.offsetTopPx + band.heightPx - lift}px`,
  };
}

export function useKeyboardBand(): MobileViewportMetrics | undefined {
  const [band, setBand] = useState<MobileViewportMetrics>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const desktop = window.matchMedia(DESKTOP_LAYOUT_QUERY);
    let restingLayoutHeight = Math.round(
      Math.max(window.innerHeight, document.documentElement.clientHeight),
    );
    let frame: number | undefined;
    const sync = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const layoutHeight = window.innerHeight;
        const metrics = mobileViewportMetrics({
          documentClientHeight:
            document.documentElement.clientHeight || layoutHeight,
          editableFocused: isEditableElement(document.activeElement),
          layoutHeight,
          mobile: !desktop.matches,
          restingLayoutHeight,
          visualHeight: viewport.height,
          visualOffsetTop: viewport.offsetTop,
        });
        restingLayoutHeight = nextRestingLayoutHeight({
          keyboardOpen: metrics?.keyboardOpen ?? false,
          layoutHeight,
          previousRestingLayoutHeight: restingLayoutHeight,
        });
        const next = metrics?.keyboardOpen ? metrics : undefined;
        setBand((current) =>
          current?.heightPx === next?.heightPx &&
          current?.offsetTopPx === next?.offsetTopPx
            ? current
            : next,
        );
      });
    };
    sync();
    window.addEventListener("resize", sync);
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener("resize", sync);
      viewport.removeEventListener("resize", sync);
      viewport.removeEventListener("scroll", sync);
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
    };
  }, []);
  return band;
}
