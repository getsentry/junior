import { X } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { useMobileLayoutWhileOpen } from "../layoutMedia";
import { cn } from "../styles";
import { BottomSheetContent } from "./BottomSheetContent";
import { Button } from "./ui/button";
import {
  Drawer as DrawerRoot,
  DrawerClose,
  DrawerContent as DrawerPopup,
} from "./ui/drawer";
import { useSheet } from "./ui/useSheet";

export type DrawerProps = {
  actions?: ReactNode;
  children: ReactNode;
  closeLabel: string;
  flush?: boolean;
  header: ReactNode;
  subheader?: ReactNode;
  onClose(): void;
  openKey: string;
  width?: "default" | "wide" | "narrow";
} & ({ titleId: string; label?: never } | { label: string; titleId?: never });

export function DrawerContent(props: DrawerProps) {
  const mobile = useMobileLayoutWhileOpen(true);
  if (!mobile) return <SideDrawer {...props} />;
  return (
    <BottomSheetContent
      actions={props.actions}
      bodyClassName={props.flush ? undefined : "p-4"}
      closeLabel={props.closeLabel}
      label={props.label ?? props.closeLabel}
      onClose={props.onClose}
      subheader={props.subheader}
      title={props.header}
      titleId={props.titleId}
    >
      {props.children}
    </BottomSheetContent>
  );
}

function SideDrawer(props: DrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const sheet = useSheet(props.onClose, closeRef);
  return (
    <DrawerRoot {...sheet.rootProps} swipeDirection="right">
      <DrawerPopup
        {...sheet.contentProps}
        aria-label={props.label}
        aria-labelledby={props.titleId}
        data-dashboard-modal=""
        className={cn(
          "data-[swipe-axis=x]:[--drawer-content-width:100%] data-[swipe-axis=x]:sm:[--drawer-content-width:100%]",
          "max-md:data-[swipe-direction=right]:rounded-l-none max-md:data-[swipe-direction=right]:border-l-0",
          props.width === "wide"
            ? "data-[swipe-axis=x]:md:[--drawer-content-width:min(760px,94vw)]"
            : props.width === "narrow"
              ? "data-[swipe-axis=x]:md:[--drawer-content-width:min(440px,94vw)]"
              : "data-[swipe-axis=x]:md:[--drawer-content-width:min(560px,94vw)]",
        )}
      >
        <header className="relative z-10 shrink-0 border-b border-dashboard-border bg-dashboard-bg-elevated px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-5">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">{props.header}</div>
            <div className="flex shrink-0 items-center gap-1.5">
              {props.actions}
              <DrawerClose
                render={
                  <Button
                    variant="ghost"
                    ref={closeRef}
                    aria-label={props.closeLabel}
                    size="icon"
                  />
                }
              >
                <X aria-hidden="true" size={15} strokeWidth={2.25} />
              </DrawerClose>
            </div>
          </div>
          {props.subheader}
        </header>
        <div
          className={cn(
            "min-h-0 flex-1 overflow-auto",
            props.flush
              ? "pb-[env(safe-area-inset-bottom)]"
              : "px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5",
          )}
        >
          {props.children}
        </div>
      </DrawerPopup>
    </DrawerRoot>
  );
}
