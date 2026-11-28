import { cn } from "../styles";
import type { Conversation } from "../types";

/**
 * What a status indicator shows: an amber dot, a red dot, a rippling dot, or
 * a ring.
 */
export const STATUS_INDICATOR_STATES = [
  "needs_you",
  "failed",
  "working",
  "done",
] as const;

type StatusIndicatorState = (typeof STATUS_INDICATOR_STATES)[number];

/**
 * The facts that decide the indicator of a Conversation, a Thread, a child
 * agent, or a Space. Each surface maps its own data to these.
 */
type StatusIndicatorSource = {
  archivedAt?: string | null | undefined;
  /** A Turn waits on the viewer to sign in. */
  awaitingAuthorization?: boolean | undefined;
  latestTurnFailed?: boolean | undefined;
  treeState?: Conversation["treeState"];
  turnActive?: boolean | undefined;
  /** An Inbox ask waits on the viewer. */
  waitsOnViewer?: boolean | undefined;
};

/**
 * Pick the indicator for today's status data. Every status indicator, sort,
 * and filter reads it, so a change to the statuses changes only this. An
 * archived row shows none.
 */
export function statusIndicatorState(
  source: StatusIndicatorSource,
): StatusIndicatorState | undefined {
  // Planned statuses: needs_input is amber, failed is red, working ripples,
  // idle is the ring, and done, stopped, or archived shows nothing. Today a
  // failed Turn also reads as `needs_you`, so it is red unless an ask or a
  // sign-in waits on the viewer.
  if (source.archivedAt) return undefined;
  if (source.waitsOnViewer || source.awaitingAuthorization) return "needs_you";
  if (source.latestTurnFailed) return "failed";
  if (source.treeState === "needs_you") return "needs_you";
  if (source.treeState === "working" || source.turnActive) return "working";
  return "done";
}

/** Say whether an indicator asks for the viewer: amber or red. */
export function needsViewer(state: StatusIndicatorState | undefined): boolean {
  return state === "needs_you" || state === "failed";
}

/**
 * Pick the indicator of a Space row. A Space whose Threads need nothing
 * shows none (`design/spaces.md`).
 */
export function spaceIndicatorState(
  space: StatusIndicatorSource,
): StatusIndicatorState | undefined {
  const state = statusIndicatorState(space);
  return state === "done" ? undefined : state;
}

const LABELS: Record<StatusIndicatorState, string> = {
  done: "Done",
  failed: "Failed",
  needs_you: "Waiting on you",
  working: "Working",
};

// Working sends a soft ripple out from the dot. Under reduced motion the
// ripple holds still as a faint ring.
const DOT_CLASSES: Record<StatusIndicatorState, string> = {
  done: "border-[1.5px] border-dashboard-text-faint opacity-75",
  failed: "bg-dashboard-failed shadow-dashboard-failed",
  needs_you: "bg-dashboard-needs-you shadow-dashboard-needs-you",
  working:
    "relative bg-dashboard-text-faint after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-dashboard-text-faint after:content-[''] after:animate-status-ripple motion-reduce:after:animate-none motion-reduce:after:scale-160 motion-reduce:after:opacity-35",
};

/**
 * Show the status of a Conversation, Thread, child agent, or Space as one
 * dot in a 0.875rem box, the size of the icons beside it. Hover shows the
 * label.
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
      <span className={cn("size-2 rounded-full", DOT_CLASSES[props.state])} />
    </span>
  );
}
