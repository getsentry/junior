import type { MouseEvent as ReactMouseEvent } from "react";
import { useHref, useNavigate } from "react-router";

function onControl(event: { currentTarget: Element; target: EventTarget }) {
  const { target } = event;
  return (
    !(target instanceof Element) ||
    !event.currentTarget.contains(target) ||
    Boolean(target.closest("a, button"))
  );
}

export function useOpenPath(path: string) {
  const navigate = useNavigate();
  const href = useHref(path);
  return (event: MouseEvent) => {
    if (event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey)
      window.open(href, "_blank", "noopener");
    else void navigate(path);
  };
}

export function openOnClick(
  open: (event: MouseEvent) => void,
  toggle?: () => void,
) {
  return {
    onAuxClick: (event: ReactMouseEvent<HTMLElement>) => {
      if (event.button !== 1 || toggle || onControl(event)) return;
      open(event.nativeEvent);
    },
    onMouseDown: (event: ReactMouseEvent<HTMLElement>) => {
      if (event.button === 1 && !toggle && !onControl(event))
        event.preventDefault();
    },
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      if (event.button !== 0 || onControl(event)) return;
      if (toggle) return toggle();
      if (window.getSelection()?.isCollapsed === false) return;
      open(event.nativeEvent);
    },
  };
}

export function onLinkOpen(opened: (() => void) | undefined) {
  return {
    onAuxClick: (event: ReactMouseEvent<HTMLElement>) => {
      if (event.button === 1) opened?.();
    },
    onClick: opened,
  };
}
