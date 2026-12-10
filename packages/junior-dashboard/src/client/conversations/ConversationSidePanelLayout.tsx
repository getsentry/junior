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
} from "./conversationSidebarLayout";

const SIDE_PANEL_ID = "conversation-side-panel";
const TRANSCRIPT_MIN_WIDTH = "28rem";

/** Show the transcript with its open side panel in a resizable column. */
export function ConversationSidePanelLayout(props: {
  children: ReactNode;
  /** Details, event details, turn context, a Quick question, or a preview. */
  side?: ReactNode;
  /** The width rules of the side panel. Details when unset. */
  sideWidth?: SidePanelWidthKind;
}) {
  const widthKind = props.sideWidth ?? "details";
  const width = SIDE_PANEL_WIDTHS[widthKind];
  const panelFits = useDetailsPanel();
  const groupRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const sidePanel = useRef<PanelImperativeHandle>(null);
  const sheetSlotRef = useRef<HTMLDivElement>(null);
  // Below the panel width, side panels show as bottom sheets instead. The
  // side panel renders into one host node that moves between the column and
  // the sheet slot, so it keeps its state and focus at that width change.
  // A server render has no document, so it renders the side panel inline.
  const [host] = useState(() => {
    if (typeof document === "undefined") return undefined;
    const element = document.createElement("div");
    element.className = "grid min-h-0 min-w-0";
    return element;
  });
  const open = props.side !== undefined;
  const resizable = open && panelFits;
  // The panel group remembers a layout for each set of panel ids, as shares
  // of its width then. A panel that opens again with the same id takes that
  // old share of a column of another width, and ends a few px off its
  // chosen width. So each time the panel opens, it gets a new id.
  const [wasResizable, setWasResizable] = useState(resizable);
  const [panelOpens, setPanelOpens] = useState(0);
  if (resizable !== wasResizable) {
    setWasResizable(resizable);
    if (resizable) setPanelOpens((count) => count + 1);
  }
  // Another kind is another panel, so it opens at its own width.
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
          // Save only the reader's own resize, after it ends. Mount and
          // constraint passes can squeeze the panel below the chosen width.
          if (!meta.isUserInteraction) {
            // A panel that opens while its column still resizes converts its
            // chosen width to a share of that column, rounded, so it can end
            // a fraction of a px off. Size it again against the new column.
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
        {/* Keep the transcript mounted when the side panel opens or closes. */}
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
