import { useEffect, type RefObject } from "react";

import { acquireBodyScrollLock, releaseBodyScrollLock } from "./bodyScrollLock";
import { DESKTOP_LAYOUT_QUERY } from "./layoutMedia";

const viewportHeightProperty = "--dashboard-viewport-height";
const viewportOffsetTopProperty = "--dashboard-viewport-offset-top";
const keyboardOpenProperty = "--dashboard-keyboard-open";
export const composerDockPaddingProperty = "--dashboard-composer-dock-padding";
const KEYBOARD_OPEN_HEIGHT_DELTA_PX = 100;
const COMPOSER_DOCK_PADDING_KEYBOARD_OPEN = "0.375rem";
const COMPOSER_DOCK_PADDING_KEYBOARD_CLOSED =
  "max(0.375rem, env(safe-area-inset-bottom))";

export type MobileViewportMetrics = {
  heightPx: number;
  keyboardOpen: boolean;
  offsetTopPx: number;
};

export function mobileViewportMetrics(input: {
  documentClientHeight: number;
  editableFocused: boolean;
  layoutHeight: number;
  mobile: boolean;
  restingLayoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
}): MobileViewportMetrics | null {
  if (!input.mobile) return null;

  const layoutHeight = Math.max(0, Math.round(input.layoutHeight));
  const visualHeight = Math.max(0, Math.round(input.visualHeight));
  const restingLayoutHeight = Math.max(
    0,
    Math.round(input.restingLayoutHeight),
  );
  const visualOffsetTop = Math.max(0, Math.round(input.visualOffsetTop));
  const layoutVisualDelta = layoutHeight - visualHeight;
  const resizesVisualOpen = layoutVisualDelta >= KEYBOARD_OPEN_HEIGHT_DELTA_PX;
  const bothShrunkTogether =
    Math.abs(layoutVisualDelta) < KEYBOARD_OPEN_HEIGHT_DELTA_PX &&
    restingLayoutHeight - Math.min(layoutHeight, visualHeight) >=
      KEYBOARD_OPEN_HEIGHT_DELTA_PX;
  const resizesContentOpen =
    bothShrunkTogether && (input.editableFocused || visualOffsetTop > 0);
  const keyboardOpen = resizesVisualOpen || resizesContentOpen;

  if (!keyboardOpen) {
    return {
      heightPx: layoutHeight,
      keyboardOpen: false,
      offsetTopPx: 0,
    };
  }

  const pageHeight = Math.max(
    layoutHeight,
    Math.round(input.documentClientHeight),
  );
  const maxOffsetTop = Math.max(0, pageHeight - visualHeight);
  return {
    heightPx: visualHeight,
    keyboardOpen: true,
    offsetTopPx: Math.min(visualOffsetTop, maxOffsetTop),
  };
}

export function nextRestingLayoutHeight(input: {
  keyboardOpen: boolean;
  layoutHeight: number;
  previousRestingLayoutHeight: number;
}): number {
  const layoutHeight = Math.max(0, Math.round(input.layoutHeight));
  if (input.keyboardOpen) {
    return Math.max(0, Math.round(input.previousRestingLayoutHeight));
  }
  return layoutHeight;
}

export function useMobileViewportHeight(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root || typeof window === "undefined") return;

    const desktop = window.matchMedia(DESKTOP_LAYOUT_QUERY);
    const viewport = window.visualViewport;
    let frame: number | undefined;
    let lastHeight = "";
    let lastOffsetTop = "";
    let lastKeyboardOpen = "";
    let lastDockPadding = "";
    let restingLayoutHeight = Math.round(window.innerHeight);
    let wasMobile = !desktop.matches;
    let documentScrollLocked = false;

    const setDocumentScrollLocked = (locked: boolean) => {
      if (documentScrollLocked === locked) return;
      documentScrollLocked = locked;
      if (locked) {
        acquireBodyScrollLock();
        return;
      }
      releaseBodyScrollLock();
    };

    const clearViewportProperties = () => {
      if (lastHeight !== "") {
        root.style.removeProperty(viewportHeightProperty);
        lastHeight = "";
      }
      if (lastOffsetTop !== "") {
        root.style.removeProperty(viewportOffsetTopProperty);
        document.documentElement.style.removeProperty(
          viewportOffsetTopProperty,
        );
        lastOffsetTop = "";
      }
      if (lastKeyboardOpen !== "") {
        root.style.removeProperty(keyboardOpenProperty);
        lastKeyboardOpen = "";
      }
      if (lastDockPadding !== "") {
        root.style.removeProperty(composerDockPaddingProperty);
        lastDockPadding = "";
      }
    };

    const syncHeight = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        const layoutHeight = window.innerHeight;
        const documentClientHeight =
          document.documentElement.clientHeight || layoutHeight;
        const visualHeight = viewport?.height ?? layoutHeight;
        const visualOffsetTop = viewport?.offsetTop ?? 0;
        const editableFocused = isEditableElement(document.activeElement);
        const isMobile = !desktop.matches;
        if (!isMobile) {
          restingLayoutHeight = nextRestingLayoutHeight({
            keyboardOpen: false,
            layoutHeight,
            previousRestingLayoutHeight: restingLayoutHeight,
          });
          wasMobile = false;
          setDocumentScrollLocked(false);
          clearViewportProperties();
          frame = undefined;
          return;
        }
        if (!wasMobile) {
          restingLayoutHeight = Math.round(layoutHeight);
          wasMobile = true;
        }
        const metrics = mobileViewportMetrics({
          documentClientHeight,
          editableFocused,
          layoutHeight,
          mobile: true,
          restingLayoutHeight,
          visualHeight,
          visualOffsetTop,
        });

        if (!metrics) {
          setDocumentScrollLocked(false);
          clearViewportProperties();
          frame = undefined;
          return;
        }

        restingLayoutHeight = nextRestingLayoutHeight({
          keyboardOpen: metrics.keyboardOpen,
          layoutHeight,
          previousRestingLayoutHeight: restingLayoutHeight,
        });

        setDocumentScrollLocked(true);
        const nextHeight = `${metrics.heightPx}px`;
        const nextOffsetTop = `${metrics.offsetTopPx}px`;
        const nextKeyboardOpen = metrics.keyboardOpen ? "1" : "0";
        const nextDockPadding = metrics.keyboardOpen
          ? COMPOSER_DOCK_PADDING_KEYBOARD_OPEN
          : COMPOSER_DOCK_PADDING_KEYBOARD_CLOSED;
        if (lastHeight !== nextHeight) {
          root.style.setProperty(viewportHeightProperty, nextHeight);
          lastHeight = nextHeight;
        }
        if (lastOffsetTop !== nextOffsetTop) {
          root.style.setProperty(viewportOffsetTopProperty, nextOffsetTop);
          document.documentElement.style.setProperty(
            viewportOffsetTopProperty,
            nextOffsetTop,
          );
          lastOffsetTop = nextOffsetTop;
        }
        if (lastKeyboardOpen !== nextKeyboardOpen) {
          root.style.setProperty(keyboardOpenProperty, nextKeyboardOpen);
          lastKeyboardOpen = nextKeyboardOpen;
        }
        if (lastDockPadding !== nextDockPadding) {
          root.style.setProperty(composerDockPaddingProperty, nextDockPadding);
          lastDockPadding = nextDockPadding;
        }
        frame = undefined;
      });
    };

    syncHeight();
    desktop.addEventListener("change", syncHeight);
    window.addEventListener("resize", syncHeight);
    viewport?.addEventListener("resize", syncHeight);
    viewport?.addEventListener("scroll", syncHeight);
    document.addEventListener("focusin", syncHeight);
    document.addEventListener("focusout", syncHeight);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      desktop.removeEventListener("change", syncHeight);
      window.removeEventListener("resize", syncHeight);
      viewport?.removeEventListener("resize", syncHeight);
      viewport?.removeEventListener("scroll", syncHeight);
      document.removeEventListener("focusin", syncHeight);
      document.removeEventListener("focusout", syncHeight);
      setDocumentScrollLocked(false);
      clearViewportProperties();
    };
  }, [enabled, rootRef]);
}

export function isEditableElement(element: Element | null): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}
