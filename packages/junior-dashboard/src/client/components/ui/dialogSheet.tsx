import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import { cn } from "@dashboard/lib/utils";
import { keyboardBandStyle, useKeyboardBand } from "@dashboard/keyboardBand";

import { Button } from "./button";
import {
  DIALOG_BODY_CLASS,
  type DialogContentProps,
  type DialogProps,
} from "./dialog";
import { Drawer, DrawerContent } from "./drawer";

export function DialogSheetRoot(props: Omit<DialogProps, "phoneFullScreen">) {
  return <Drawer data-slot="dialog" {...props} />;
}

export function DialogSheetContent({
  children,
  className,
  phoneSize,
  ...props
}: DialogContentProps) {
  const band = useKeyboardBand();
  const grabberRef = useRef<HTMLDivElement>(null);
  const formHeight = useFormHeight(
    grabberRef,
    Boolean(band) && phoneSize !== "full",
  );
  return (
    <DrawerContent
      {...props}
      className={cn(
        "mx-auto w-full max-w-2xl bg-dashboard-bg-elevated",
        phoneSize === "full" && !band && "h-[85dvh]",
      )}
      data-dashboard-modal=""
      data-slot="dialog-content"
      forceOverlay
      style={keyboardBandStyle(
        band,
        phoneSize === "full" ? undefined : formHeight,
      )}
    >
      <div
        aria-hidden="true"
        ref={grabberRef}
        className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-dashboard-border-strong"
      />
      <DialogPrimitive.Close
        render={
          <Button
            aria-label="Close"
            className="absolute top-3 right-2 z-10 pointer-coarse:size-11"
            size="icon"
            variant="ghost"
          />
        }
      >
        <XIcon aria-hidden="true" size={16} strokeWidth={2.25} />
      </DialogPrimitive.Close>
      <div
        className={cn(
          DIALOG_BODY_CLASS,
          "min-h-0 flex-1 [&_[data-slot=dialog-title]]:pr-10",
          phoneSize === "full"
            ? [className, !band && "pb-[env(safe-area-inset-bottom)]"]
            : [
                className,
                "overflow-y-auto overscroll-contain px-5 pt-3",
                band ? "pb-5" : "pb-[max(1.25rem,env(safe-area-inset-bottom))]",
              ],
        )}
      >
        {children}
      </div>
    </DrawerContent>
  );
}

function useFormHeight(
  childRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = childRef.current?.closest<HTMLElement>(
      '[data-slot="dialog-content"]',
    );
    if (!enabled || !element) return;
    const sync = () => setHeight(element.offsetHeight);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [childRef, enabled]);
  return height;
}
