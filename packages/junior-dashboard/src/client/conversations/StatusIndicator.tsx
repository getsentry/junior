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

// Amber and red are small solid dots. Working is a ring, 2px wider so its
// hole stays open and it stays on whole pixels, that sends a soft ripple
// out. Under reduced motion only the ring shows. The ripple is the ring's
// box, set from its center: Chrome draws the 1.5px border 1px wide, so an
// inset of the border width put the ripple on a half pixel.
const DOT_CLASSES: Record<StatusIndicatorState, string> = {
  failed: "size-1.5 bg-dashboard-failed",
  needs_input: "size-1.5 bg-dashboard-needs-you",
  working:
    "relative size-2 border-[1.5px] border-dashboard-text-muted after:absolute after:inset-[calc(50%-0.25rem)] after:rounded-full after:border after:border-dashboard-text-muted after:content-[''] after:animate-status-ripple motion-reduce:after:hidden",
};

// A CSS animation starts when its element mounts, so rings that mount at
// different times ripple out of step. As each ripple starts, it moves onto
// the document timeline's clock, so every ring on the page ripples together.
function alignRipple(event: AnimationEvent<HTMLSpanElement>) {
  for (const animation of event.currentTarget.getAnimations({
    subtree: true,
  })) {
    animation.startTime = 0;
  }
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
      <span
        className={cn("-translate-y-px rounded-full", DOT_CLASSES[props.state])}
        onAnimationStart={alignRipple}
      />
    </span>
  );
}
