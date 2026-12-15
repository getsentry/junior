import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { cva, type VariantProps } from "class-variance-authority";
import {
  createContext,
  useContext,
  useId,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { cn } from "@dashboard/lib/utils";

function TooltipProvider({
  delay = 0,
  closeDelay = 150,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delay={delay}
      closeDelay={closeDelay}
      {...props}
    />
  );
}

const TooltipDescriptionContext = createContext<string | undefined>(undefined);

const TOOLTIP_MEDIA_QUERY =
  "(min-width: 48rem) and (hover: hover) and (pointer: fine)";

function subscribeToTooltipMedia(onChange: () => void) {
  const media = window.matchMedia(TOOLTIP_MEDIA_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function tooltipMediaMatches() {
  return window.matchMedia(TOOLTIP_MEDIA_QUERY).matches;
}

function Tooltip({
  disabled,
  onOpenChange,
  open: openProp,
  ...props
}: TooltipPrimitive.Root.Props) {
  const available = useSyncExternalStore(
    subscribeToTooltipMedia,
    tooltipMediaMatches,
    () => false,
  );
  const id = useId();
  const [openState, setOpenState] = useState(props.defaultOpen ?? false);
  const open = available && (openProp ?? openState);
  return (
    <TooltipDescriptionContext.Provider value={open ? id : undefined}>
      <TooltipPrimitive.Root
        data-slot="tooltip"
        disabled={disabled || !available}
        onOpenChange={(next, details) => {
          setOpenState(next);
          onOpenChange?.(next, details);
        }}
        open={openProp}
        {...props}
      />
    </TooltipDescriptionContext.Provider>
  );
}

function TooltipTrigger({
  closeOnClick = false,
  ...props
}: TooltipPrimitive.Trigger.Props) {
  const describedBy = useContext(TooltipDescriptionContext);
  return (
    <TooltipPrimitive.Trigger
      aria-describedby={describedBy}
      closeOnClick={closeOnClick}
      data-slot="tooltip-trigger"
      {...props}
    />
  );
}

const tooltipContentVariants = cva(
  "z-50 select-text rounded-md border border-input bg-secondary font-sans text-xs shadow-2xl shadow-black/70 outline-none",
  {
    variants: {
      size: {
        default:
          "min-w-36 max-w-lg px-3 py-2 leading-relaxed text-muted-foreground",
        compact: "px-2.5 py-1.5 leading-none text-foreground",
      },
    },
    defaultVariants: { size: "default" },
  },
);

function TooltipContent({
  className,
  side = "top",
  sideOffset = 10,
  align = "center",
  size,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<TooltipPrimitive.Positioner.Props, "align" | "side" | "sideOffset"> &
  VariantProps<typeof tooltipContentVariants>) {
  const id = useContext(TooltipDescriptionContext);
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        collisionPadding={8}
        positionMethod="fixed"
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50 data-anchor-hidden:invisible"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          id={id}
          role="tooltip"
          className={cn(tooltipContentVariants({ size }), className)}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

function TooltipTitle({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("mb-1 font-semibold text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipTitle,
  TooltipProvider,
  tooltipContentVariants,
};
