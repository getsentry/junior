import type { AnimationEvent } from "react";

import { cn } from "../styles";
import type { ThreadStatus } from "../types";

export const STATUS_INDICATOR_STATES = [
  "needs_input",
  "failed",
  "working",
] as const;

type StatusIndicatorState = (typeof STATUS_INDICATOR_STATES)[number];

type StatusIndicatorSource = {
  archivedAt?: string | null | undefined;
  status?: ThreadStatus | undefined;
  treeState?: ThreadStatus | undefined;
};

export function statusIndicatorState(
  source: StatusIndicatorSource,
): StatusIndicatorState | undefined {
  if (source.archivedAt) return undefined;
  const status = source.treeState ?? source.status;
  return status === "needs_input" || status === "failed" || status === "working"
    ? status
    : undefined;
}

export function needsViewer(state: StatusIndicatorState | undefined): boolean {
  return state === "needs_input" || state === "failed";
}

const LABELS: Record<StatusIndicatorState, string> = {
  failed: "Failed",
  needs_input: "Needs input",
  working: "Working",
};

const DOT_CLASSES: Record<Exclude<StatusIndicatorState, "working">, string> = {
  failed: "bg-dashboard-failed",
  needs_input: "bg-dashboard-needs-you",
};

function alignRipple(event: AnimationEvent<Element>) {
  for (const animation of event.currentTarget.getAnimations({
    subtree: true,
  })) {
    animation.startTime = 0;
  }
}

function WorkingRing() {
  return (
    <svg
      aria-hidden="true"
      className="size-3.5 -translate-y-px overflow-visible text-dashboard-text-muted"
      fill="none"
      onAnimationStart={alignRipple}
      stroke="currentColor"
      viewBox="0 0 14 14"
    >
      <circle cx="7" cy="7" r="3.5" />
      <circle
        className="origin-center transform-fill animate-status-ripple motion-reduce:hidden"
        cx="7"
        cy="7"
        r="3.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function StatusIndicator(props: {
  className?: string;
  state: StatusIndicatorState | undefined;
}) {
  if (!props.state) return null;
  const label = LABELS[props.state];
  return (
    <span
      aria-label={label}
      className={cn(
        "inline-grid size-3.5 shrink-0 place-items-center",
        props.className,
      )}
      role="img"
      title={label}
    >
      {props.state === "working" ? (
        <WorkingRing />
      ) : (
        <span
          className={cn(
            "size-1.5 -translate-y-px rounded-full",
            DOT_CLASSES[props.state],
          )}
        />
      )}
    </span>
  );
}
