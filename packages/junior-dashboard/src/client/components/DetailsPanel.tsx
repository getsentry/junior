import { ArrowLeft, X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

import { Button } from "./ui/button";
import { BottomSheet, type BottomSheetProps } from "./BottomSheet";
import { Drawer } from "./Drawer";

const panelMediaQuery = "(min-width: 80rem)";

function subscribeToPanelLayout(onChange: () => void) {
  const media = window.matchMedia(panelMediaQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function hasPanelSpace() {
  return window.matchMedia(panelMediaQuery).matches;
}

export function useDetailsPanel(): boolean {
  return useSyncExternalStore(
    subscribeToPanelLayout,
    hasPanelSpace,
    () => false,
  );
}

export function DetailsPanel(props: {
  actions?: ReactNode | undefined;
  back?: BottomSheetProps["back"];
  children: ReactNode;
  onClose(): void;
  label: string;
  title: ReactNode;
  sheetTitle?: string | undefined;
  overlay?: boolean | undefined;
}) {
  const { onClose, overlay } = props;
  const closeLabel = `Close ${props.label.toLowerCase()}`;
  const panel = useDetailsPanel();
  const closeRef = useRef<HTMLButtonElement>(null);
  const wasPanel = useRef(panel);
  useEffect(() => {
    if (
      panel &&
      !wasPanel.current &&
      !document.querySelector("[data-dashboard-modal]")
    ) {
      closeRef.current?.focus({ preventScroll: true });
    }
    wasPanel.current = panel;
  }, [panel]);
  useEffect(() => {
    if (!panel || overlay) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.repeat &&
        !document.querySelector("[data-dashboard-modal]")
      ) {
        event.preventDefault();
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [panel, overlay, onClose]);
  if (!panel) {
    return (
      <BottomSheet
        back={props.back}
        label={props.label}
        onClose={onClose}
        stayBehind
        title={props.sheetTitle}
      >
        {props.actions ? (
          <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto]">
            <div className="min-h-0">{props.children}</div>
            <div className="flex justify-end gap-1 border-t border-dashboard-border px-4 py-2">
              {props.actions}
            </div>
          </div>
        ) : (
          props.children
        )}
      </BottomSheet>
    );
  }

  if (overlay) {
    return (
      <Drawer
        actions={props.actions}
        closeLabel={closeLabel}
        header={props.title}
        label={props.label}
        onClose={onClose}
        openKey={props.label}
        width="wide"
      >
        {props.children}
      </Drawer>
    );
  }

  return (
    <aside
      aria-label={props.label}
      data-escape-owner=""
      className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] border-l border-dashboard-border bg-dashboard-bg-elevated"
    >
      <header className="box-content flex h-header items-center justify-between gap-3 border-b border-dashboard-border pl-5 pr-4">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {props.back ? (
            <Button
              variant="ghost"
              aria-label={props.back.label}
              className="-ml-2"
              onClick={props.back.onBack}
              size="icon"
            >
              <ArrowLeft aria-hidden="true" size={15} />
            </Button>
          ) : null}
          <div className="min-w-0 flex-1">{props.title}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {props.actions}
          <Button
            variant="ghost"
            ref={closeRef}
            aria-label={closeLabel}
            data-slot="details-panel-close"
            onClick={onClose}
            size="icon"
          >
            <X aria-hidden="true" size={16} strokeWidth={1.9} />
          </Button>
        </div>
      </header>
      <div className="thin-scrollbar min-h-0 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        {props.children}
      </div>
    </aside>
  );
}
