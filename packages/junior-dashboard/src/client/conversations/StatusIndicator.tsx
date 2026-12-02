import type { AnimationEvent } from "react";

import { cn } from "../styles";
import type { ConversationStatus } from "../types";

/**
 * What a status indicator shows: an amber dot, a red dot, or a rippling ring.
 * A row with none shows nothing.
 */
export const STATUS_INDICATOR_STATES = [
  "needs_input",
  "failed",
  "working",
] as const;

type StatusIndicatorState = (typeof STATUS_INDICATOR_STATES)[number];

/**
 * The status of a Conversation, a Thread, a child agent, or a Space. A row
 * with a tree shows its roll-up, `treeState`, and other rows their own
 * `status`.
 */
type StatusIndicatorSource = {
  archivedAt?: string | null | undefined;
  status?: ConversationStatus | undefined;
  treeState?: ConversationStatus | undefined;
};

/**
 * Pick the indicator for a status. Every status indicator, sort, and filter
 * reads it. Idle, done, stopped, and archived rows show none.
 */
export function statusIndicatorState(
  source: StatusIndicatorSource,
): StatusIndicatorState | undefined {
  if (source.archivedAt) return undefined;
  const status = source.treeState ?? source.status;
  return status === "needs_input" || status === "failed" || status === "working"
    ? status
    : undefined;
}

/** Say whether an indicator asks for the viewer: amber or red. */
export function needsViewer(state: StatusIndicatorState | undefined): boolean {
  return state === "needs_input" || state === "failed";
}

const LABELS: Record<StatusIndicatorState, string> = {
  failed: "Failed",
  needs_input: "Needs input",
  working: "Working",
};

// Amber and red are small solid dots.
const DOT_CLASSES: Record<Exclude<StatusIndicatorState, "working">, string> = {
  failed: "bg-dashboard-failed",
  needs_input: "bg-dashboard-needs-you",
};

// A CSS animation starts when its element mounts, so rings that mount at
// different times ripple out of step. As each ripple starts, it moves onto
// the document timeline's clock, so every ring on the page ripples together.
function alignRipple(event: AnimationEvent<Element>) {
  for (const animation of event.currentTarget.getAnimations({
    subtree: true,
  })) {
    animation.startTime = 0;
  }
}

// Working is a thin ring that sends a fainter ring out as it fades. Both are
// circles on one center in one SVG, so the ripple stays on the ring at any
// position and pixel ratio. Its stroke does not scale, so it stays a hairline
// as it grows. Under reduced motion only the ring shows.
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

/**
 * Show the status of a Conversation, Thread, child agent, or Space as one
 * dot or ring in a 0.875rem box, the size of the icons beside it. Hover
 * shows the label.
 */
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
      {/* Text ink sits above the middle of its line box, so the dot moves up
          1px to line up with the text beside it. */}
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
