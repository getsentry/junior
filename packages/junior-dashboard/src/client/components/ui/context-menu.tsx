import type * as React from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { cn } from "@dashboard/lib/utils";
import { useMobileLayout } from "@dashboard/layoutMedia";

import {
  PHONE_MENU_GROUP_CLASS,
  PHONE_MENU_ITEM_CLASS,
  PHONE_SHEET_POPUP_CLASS,
  PHONE_SHEET_POSITIONER_CLASS,
} from "./phoneSheet";

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuTrigger({
  className,
  onTouchEnd,
  ...props
}: ContextMenuPrimitive.Trigger.Props) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn("select-none", className)}
      onTouchEnd={(event) => {
        if (event.currentTarget.hasAttribute("data-popup-open")) {
          event.preventDefault();
        }
        onTouchEnd?.(event);
      }}
      {...props}
    />
  );
}

const browserMenuOnLinks = {
  onContextMenu: leaveToBrowser,
  onTouchStart: leaveToBrowser,
  style: { WebkitTouchCallout: "default" },
} satisfies Pick<
  ContextMenuPrimitive.Trigger.Props,
  "onContextMenu" | "onTouchStart" | "style"
>;

function leaveToBrowser(
  event: React.SyntheticEvent & { preventBaseUIHandler(): void },
) {
  const { target } = event;
  if (!(target instanceof Element)) return;
  const hit = target.closest("a[href], img");
  if (!hit || hit.closest("[data-row-menu]")) return;
  event.preventBaseUIHandler();
  event.stopPropagation();
}

function ContextMenuContent({
  className,
  children,
  align = "start",
  alignOffset = 4,
  side = "right",
  sideOffset = 0,
  ...props
}: ContextMenuPrimitive.Popup.Props &
  Pick<
    ContextMenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  const mobile = useMobileLayout();
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        className={cn(
          "isolate z-50 outline-none",
          PHONE_SHEET_POSITIONER_CLASS,
        )}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={cn(
            "z-50 max-h-(--available-height) min-w-44 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
            PHONE_SHEET_POPUP_CLASS,
          )}
          {...props}
        >
          {mobile ? (
            <>
              <div className={PHONE_MENU_GROUP_CLASS}>{children}</div>
              <div className={cn(PHONE_MENU_GROUP_CLASS, "mt-2")}>
                <ContextMenuPrimitive.Item
                  className={cn(
                    CONTEXT_MENU_ITEM_CLASS,
                    PHONE_MENU_ITEM_CLASS,
                    "justify-center font-medium",
                  )}
                >
                  Cancel
                </ContextMenuPrimitive.Item>
              </div>
            </>
          ) : (
            children
          )}
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

const CONTEXT_MENU_ITEM_CLASS =
  "group/context-menu-item relative flex items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-7.5 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5 data-[variant=destructive]:[&_svg]:text-destructive";

function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: ContextMenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(CONTEXT_MENU_ITEM_CLASS, PHONE_MENU_ITEM_CLASS, className)}
      {...props}
    />
  );
}

function ContextMenuLinkItem({
  className,
  ...props
}: ContextMenuPrimitive.LinkItem.Props) {
  return (
    <ContextMenuPrimitive.LinkItem
      data-slot="context-menu-item"
      className={cn(CONTEXT_MENU_ITEM_CLASS, PHONE_MENU_ITEM_CLASS, className)}
      {...props}
    />
  );
}

function ContextMenuSeparator({
  className,
  ...props
}: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  browserMenuOnLinks,
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLinkItem,
  ContextMenuSeparator,
};
