import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@dashboard/lib/utils";

const kbdVariants = cva("pointer-events-none font-sans select-none", {
  variants: {
    variant: {
      default:
        "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-border bg-dashboard-fill-soft px-1 text-2xs text-muted-foreground",
      plain: "",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

function Kbd({
  className,
  variant,
  ...props
}: ComponentProps<"kbd"> & VariantProps<typeof kbdVariants>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(kbdVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Kbd };
