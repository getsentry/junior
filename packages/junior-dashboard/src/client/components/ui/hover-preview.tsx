import { PreviewCard } from "@base-ui/react/preview-card";
import {
  createContext,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { cn } from "@dashboard/lib/utils";

const PREVIEW_DELAY_MS = 350;

const COLLISION_PADDING_PX = 24;

const FLIP_VERTICALLY = { fallbackAxisSide: "none" } as const;
const KEEP_SIDE = { side: "none", fallbackAxisSide: "none" } as const;

type VerticalSide = "top" | "bottom";

const PreviewsOpen = createContext(true);

const InsidePreview = createContext(false);

export function useInsideHoverPreview(): boolean {
  return useContext(InsidePreview);
}

export function HoverPreviewGate(props: {
  children: ReactNode;
  open: boolean;
}) {
  return <PreviewsOpen value={props.open}>{props.children}</PreviewsOpen>;
}

export function hoverPreviewVisible(state: {
  allowed: boolean;
  open: boolean;
  shown: boolean;
}): boolean {
  return state.open && (state.allowed || state.shown);
}

export function HoverPreview(props: {
  children: ReactNode;
  className?: string | undefined;
  content: ReactNode;
  tapToOpen?: boolean | undefined;
  trigger: ReactElement;
}) {
  const allowed = useContext(PreviewsOpen);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const visible = hoverPreviewVisible({ allowed, open, shown });
  if (visible !== shown) setShown(visible);
  const [touch, setTouch] = useState(false);
  const [lockedSide, setLockedSide] = useState<VerticalSide>();
  const lockSide = (popup: HTMLElement) => {
    const side = popup.dataset["side"];
    if (side === "top" || side === "bottom") setLockedSide(side);
  };
  return (
    <PreviewCard.Root
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setLockedSide(undefined);
      }}
      open={visible}
    >
      <PreviewCard.Trigger
        delay={PREVIEW_DELAY_MS}
        render={props.trigger}
        {...(props.tapToOpen
          ? {
              "aria-expanded": visible,
              "aria-haspopup": "dialog" as const,
              onClick: (event: MouseEvent) => {
                if (!touch || !allowed || open) return;
                event.preventDefault();
                setOpen(true);
              },
              onPointerDown: (event: PointerEvent) =>
                setTouch(event.pointerType === "touch"),
            }
          : undefined)}
      >
        {props.children}
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          className="isolate z-50"
          collisionAvoidance={lockedSide ? KEEP_SIDE : FLIP_VERTICALLY}
          collisionPadding={COLLISION_PADDING_PX}
          side={lockedSide}
          sideOffset={6}
        >
          <PreviewCard.Popup
            className={cn(
              "max-h-(--available-height) w-[30rem] max-w-[calc(100vw-3rem)] overflow-y-auto overscroll-contain rounded-xl border border-dashboard-border-emphasis bg-dashboard-surface-panel shadow-2xl shadow-black/40 outline-none",
              props.className,
            )}
            onFocus={(event) => lockSide(event.currentTarget)}
            onPointerEnter={(event) => lockSide(event.currentTarget)}
          >
            <InsidePreview value>{props.content}</InsidePreview>
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}
