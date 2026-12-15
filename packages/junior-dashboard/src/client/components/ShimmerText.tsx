import type { ReactNode } from "react";

import { cn } from "../styles";

export function ShimmerText(props: {
  active?: boolean | undefined;
  as?: "span" | "strong";
  children: ReactNode;
  className?: string;
  "aria-label"?: string | undefined;
}) {
  if (!props.active && !props.className && !props["aria-label"]) {
    return props.children;
  }
  const className = cn(props.active && "shimmer", props.className);
  if (props.as === "strong") {
    return (
      <strong aria-label={props["aria-label"]} className={className}>
        {props.children}
      </strong>
    );
  }
  return (
    <span aria-label={props["aria-label"]} className={className}>
      {props.children}
    </span>
  );
}
