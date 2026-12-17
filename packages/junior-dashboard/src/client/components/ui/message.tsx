import type { ComponentProps, ReactNode } from "react";
import { cn } from "@dashboard/lib/utils";
import { Button } from "./button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

function Message({ className, ...props }: ComponentProps<"article">) {
  return (
    <article
      data-slot="message"
      className={cn("group/message grid min-w-0", className)}
      {...props}
    />
  );
}

function MessageContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="message-content"
      className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2", className)}
      {...props}
    />
  );
}

function MessageActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="message-actions"
      className={cn(
        "flex items-center gap-0.5 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100 has-[[aria-expanded=true]]:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

function MessageAction({
  children,
  label,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label" | "children" | "size"> & {
  children: ReactNode;
  label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-slot="message-action"
            aria-label={label}
            size="icon"
            variant="ghost"
            {...props}
          >
            {children}
          </Button>
        }
      />
      <TooltipContent size="compact">{label}</TooltipContent>
    </Tooltip>
  );
}

export { Message, MessageAction, MessageActions, MessageContent };
