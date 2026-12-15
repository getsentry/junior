import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PanelImperativeHandle } from "react-resizable-panels";

import { useDetailsPanel } from "../components/DetailsPanel";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../components/ui/resizable";
import {
  readSidePanelWidth,
  saveSidePanelWidth,
  SIDE_PANEL_WIDTHS,
  type SidePanelWidthKind,
} from "./threadSidebarLayout";

const SIDE_PANEL_ID = "conversation-side-panel";
const TRANSCRIPT_MIN_WIDTH = "28rem";

export function ThreadSidePanelLayout(props: {
  children: ReactNode;
  side?: ReactNode;
  sideWidth?: SidePanelWidthKind;
}) {
  const widthKind = props.sideWidth ?? "details";
  const width = SIDE_PANEL_WIDTHS[widthKind];
  const panelFits = useDetailsPanel();
  const groupRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const sidePanel = useRef<PanelImperativeHandle>(null);
  const sheetSlotRef = useRef<HTMLDivElement>(null);
  const [host] = useState(() => {
    if (typeof document === "undefined") return undefined;
    const element = document.createElement("div");
    element.className = "grid min-h-0 min-w-0";
    return element;
  });
  const open = props.side !== undefined;
  const resizable = open && panelFits;
  const [wasResizable, setWasResizable] = useState(resizable);
  const [panelOpens, setPanelOpens] = useState(0);
  if (resizable !== wasResizable) {
    setWasResizable(resizable);
    if (resizable) setPanelOpens((count) => count + 1);
  }
  const sidePanelId = `${SIDE_PANEL_ID}-${widthKind}-${panelOpens}`;
  useLayoutEffect(() => {
    const slot = resizable ? columnRef.current : sheetSlotRef.current;
    if (host && slot && host.parentNode !== slot) slot.append(host);
  }, [host, resizable]);

  return (
    <>
      <ResizablePanelGroup
        className="min-h-0 min-w-0"
        elementRef={groupRef}
        onLayoutChanged={(layout, meta) => {
          if (!meta.isUserInteraction) {
            sidePanel.current?.resize(
              readSidePanelWidth(widthKind, groupRef.current?.offsetWidth ?? 0),
            );
            return;
          }
          const percent = layout[sidePanelId] ?? 0;
          const groupWidth = groupRef.current?.offsetWidth ?? 0;
          if (percent > 0) {
            saveSidePanelWidth(widthKind, (percent / 100) * groupWidth);
          }
        }}
      >
        <ResizablePanel
          className="grid min-h-0"
          id="conversation-transcript"
          minSize={TRANSCRIPT_MIN_WIDTH}
        >
          {props.children}
        </ResizablePanel>
        {resizable ? (
          <>
            <ResizableHandle
              aria-label="Resize details panel"
              className="w-px bg-transparent transition-colors after:w-2 focus-visible:ring-dashboard-border-interactive data-[separator=active]:bg-dashboard-border-interactive data-[separator=hover]:bg-dashboard-border-interactive"
            />
            <ResizablePanel
              className="grid min-h-0"
              data-testid={SIDE_PANEL_ID}
              defaultSize={readSidePanelWidth(
                widthKind,
                groupRef.current?.offsetWidth ?? 0,
              )}
              groupResizeBehavior="preserve-pixel-size"
              id={sidePanelId}
              panelRef={sidePanel}
              maxSize={`${width.max}rem`}
              minSize={`${width.min}rem`}
            >
              <div className="grid h-full min-h-0" ref={columnRef} />
            </ResizablePanel>
          </>
        ) : null}
      </ResizablePanelGroup>
      <div className="contents" ref={sheetSlotRef} />
      {open ? (host ? createPortal(props.side, host) : props.side) : null}
    </>
  );
}
