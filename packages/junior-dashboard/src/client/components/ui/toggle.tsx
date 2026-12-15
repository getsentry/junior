import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@dashboard/lib/utils";

const toggleVariants = cva(
  "inline-flex cursor-pointer items-center justify-center font-sans text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  {
    variants: {
      variant: {
        default:
          "h-7 min-w-10 rounded-md border border-transparent bg-transparent px-2 text-muted-foreground hover:bg-dashboard-fill-hover hover:text-foreground data-pressed:border-dashboard-border-interactive data-pressed:bg-dashboard-surface-active data-pressed:text-foreground",
        pill: "rounded-md border border-dashboard-border-strong bg-secondary px-2 py-1 leading-tight text-muted-foreground hover:border-dashboard-border-interactive hover:bg-accent hover:text-foreground data-pressed:border-dashboard-border-heavy data-pressed:bg-primary data-pressed:text-primary-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Toggle<Value extends string>({
  className,
  variant,
  ...props
}: TogglePrimitive.Props<Value> & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      data-slot="toggle"
      className={cn(toggleVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
