import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@dashboard/lib/utils";

const commandButtonClass =
  "inline-flex h-9 max-w-full items-center justify-center gap-2 rounded-md border px-3 text-sm font-medium leading-none focus-visible:outline-2 focus-visible:outline-offset-2";

export const toolbarControlBoxClass = "size-8 rounded-lg";

const buttonVariants = cva(
  "cursor-pointer font-sans no-underline transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "border-primary bg-primary text-primary-foreground hover:border-dashboard-text-subtle hover:bg-dashboard-text-subtle focus-visible:outline-ring data-disabled:hover:border-primary data-disabled:hover:bg-primary",
        outline:
          "border-input bg-secondary text-foreground hover:border-dashboard-border-heavy hover:bg-accent hover:text-foreground focus-visible:outline-ring data-disabled:hover:border-input data-disabled:hover:bg-secondary data-disabled:hover:text-foreground",
        ghost:
          "border-transparent bg-transparent text-muted-foreground hover:bg-dashboard-fill-strong hover:text-foreground focus-visible:outline-ring data-disabled:hover:bg-transparent data-disabled:hover:text-muted-foreground",
        destructive:
          "border-dashboard-border-strong bg-transparent text-muted-foreground hover:border-rose-300/40 hover:text-rose-300 focus-visible:outline-rose-300/55 data-disabled:hover:border-dashboard-border-strong data-disabled:hover:text-muted-foreground",
        link: "border-0 bg-transparent p-0 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
      },
      size: {
        default: "",
        bare: "focus-visible:outline-2",
        icon: "grid size-9 place-items-center rounded-md border-0 p-0 focus-visible:outline-2 focus-visible:outline-offset-1",
        menu: "flex w-full items-center gap-2.5 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm font-normal text-foreground hover:bg-dashboard-fill-strong focus-visible:bg-dashboard-fill-strong focus-visible:outline-none data-disabled:hover:bg-transparent [&_svg]:text-muted-foreground hover:[&_svg]:text-foreground focus-visible:[&_svg]:text-foreground data-disabled:hover:[&_svg]:text-muted-foreground",
      },
    },
    compoundVariants: [
      {
        size: "default",
        variant: ["default", "outline", "ghost", "destructive"],
        className: commandButtonClass,
      },
      {
        size: "icon",
        variant: "destructive",
        className: "hover:bg-rose-300/10 data-disabled:hover:bg-transparent",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: Omit<ButtonPrimitive.Props, "className"> &
  VariantProps<typeof buttonVariants> & { className?: string | undefined }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(
        buttonVariants({ variant, size }),
        size === "icon" && toolbarControlBoxClass,
        className,
      )}
      {...props}
    />
  );
}

export { Button, buttonVariants };
