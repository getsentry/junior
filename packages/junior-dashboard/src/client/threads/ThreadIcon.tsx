import { LockKeyhole } from "lucide-react";

import { cn } from "../styles";
import { threadIconColor, threadInitials } from "./threadIconMark";

const ICON_SIZES = {
  sm: "size-4 rounded",
  md: "size-5 rounded-md",
} as const;

const GLYPH_SIZES = {
  sm: { one: "text-2xs", two: "text-3xs tracking-tighter" },
  md: { one: "text-xs", two: "text-2xs tracking-tighter" },
} as const;

const LOCK_SIZES = {
  sm: "!size-2.5 p-px",
  md: "!size-3 p-0.5",
} as const;

export function ThreadIcon(props: {
  className?: string;
  iconId: string;
  name: string;
  visibility?: "private" | "public" | undefined;
  size: keyof typeof ICON_SIZES;
}) {
  const initials = threadInitials(props.name);
  return (
    <span
      className={cn(
        "relative grid shrink-0 place-items-center font-sans font-semibold leading-none select-none",
        ICON_SIZES[props.size],
        GLYPH_SIZES[props.size][
          Array.from(initials).length > 1 ? "two" : "one"
        ],
        threadIconColor(props.iconId),
        props.className,
      )}
    >
      <span aria-hidden="true">{initials}</span>
      {props.visibility === "private" ? (
        <LockKeyhole
          aria-label="Private Space"
          className={cn(
            "absolute -right-1 -bottom-1 rounded-full bg-dashboard-bg text-dashboard-text-muted",
            LOCK_SIZES[props.size],
          )}
          role="img"
          strokeWidth={2.5}
        />
      ) : null}
    </span>
  );
}
