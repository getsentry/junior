import {
  createContext,
  lazy,
  Suspense,
  useContext,
  type ComponentProps,
} from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "@dashboard/lib/utils";
import { useMobileLayoutWhileOpen } from "@dashboard/layoutMedia";

const loadDialogSheet = () => import("./dialogSheet");
const DialogSheetRoot = lazy(() =>
  loadDialogSheet().then((module) => ({ default: module.DialogSheetRoot })),
);
const DialogSheetContent = lazy(() =>
  loadDialogSheet().then((module) => ({ default: module.DialogSheetContent })),
);

const DialogSheet = createContext(false);

export type DialogProps = Omit<
  DialogPrimitive.Root.Props,
  "handle" | "onOpenChange"
> & {
  onOpenChange?(open: boolean, details: { cancel(): void }): void;
  phoneFullScreen?: boolean;
};

function Dialog({ phoneFullScreen, ...props }: DialogProps) {
  const sheet =
    useMobileLayoutWhileOpen(Boolean(props.open)) && !phoneFullScreen;
  return (
    <DialogSheet.Provider value={sheet}>
      {sheet ? (
        <Suspense fallback={null}>
          <DialogSheetRoot {...props} />
        </Suspense>
      ) : (
        <DialogPrimitive.Root data-slot="dialog" {...props} />
      )}
    </DialogSheet.Provider>
  );
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export const DIALOG_BODY_CLASS = "grid gap-4 text-sm text-foreground";

export type DialogContentProps = Omit<
  DialogPrimitive.Popup.Props,
  "className" | "render"
> & {
  className?: string;
  phoneSize?: "content" | "full";
};

function DialogContent({
  children,
  className,
  phoneSize,
  ...props
}: DialogContentProps) {
  const sheet = useContext(DialogSheet);
  if (sheet) {
    return (
      <DialogSheetContent
        className={className}
        phoneSize={phoneSize}
        {...props}
      >
        {children}
      </DialogSheetContent>
    );
  }
  return (
    <DialogPrimitive.Portal data-slot="dialog-portal">
      <DialogPrimitive.Backdrop
        forceRender
        data-slot="dialog-overlay"
        className="fixed inset-0 z-50 bg-dashboard-overlay transition-opacity duration-180 motion-reduce:transition-none data-ending-style:opacity-0 data-starting-style:opacity-0"
      />
      <DialogPrimitive.Popup
        data-dashboard-modal=""
        data-slot="dialog-content"
        className={cn(
          "fixed top-[max(1rem,env(safe-area-inset-top))] left-1/2 z-50 max-h-[calc(100dvh-max(1rem,env(safe-area-inset-top))-max(1rem,env(safe-area-inset-bottom)))] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 overflow-y-auto rounded-xl border border-input bg-secondary p-5 shadow-lg outline-none transition-[opacity,scale] duration-180 motion-reduce:transition-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 sm:top-[15vh] sm:max-h-[calc(85dvh-1rem)]",
          DIALOG_BODY_CLASS,
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("m-0 font-display text-lg font-medium", className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-wrap justify-end gap-2", className)}
      {...props}
    />
  );
}

export { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle };
