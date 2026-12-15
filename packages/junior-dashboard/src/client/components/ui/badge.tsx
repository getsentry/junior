import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@dashboard/lib/utils";

const badgeVariants = cva("px-1.5 font-sans", {
  variants: {
    variant: {
      highlight: "rounded-full bg-violet-300/20 text-xs text-violet-200",
      count:
        "rounded-full border border-dashboard-border-strong bg-dashboard-control text-2xs leading-none text-muted-foreground tabular-nums",
      outline:
        "rounded-md border border-border text-2xs text-muted-foreground [a]:no-underline [a]:transition-colors [a]:hover:border-dashboard-border-strong [a]:hover:bg-dashboard-fill-soft [a]:hover:text-foreground [a]:focus-visible:outline-2 [a]:focus-visible:outline-offset-1 [a]:focus-visible:outline-ring",
      secondary:
        "rounded-md bg-dashboard-fill-soft text-xs leading-4 text-dashboard-text-subtle",
      dashed:
        "rounded-md border border-dashed border-border text-xs leading-4 text-muted-foreground",
      muted:
        "rounded-sm border border-border bg-dashboard-fill-soft text-xs text-muted-foreground",
      accent:
        "rounded-sm border border-dashboard-accent/25 bg-dashboard-accent/10 text-xs text-dashboard-accent-text",
      destructive:
        "rounded-sm border border-destructive/40 text-xs text-destructive",
    },
  },
});

function Badge({
  className,
  render,
  variant,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge };
