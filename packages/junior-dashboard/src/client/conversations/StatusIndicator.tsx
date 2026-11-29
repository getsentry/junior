import { cn } from "../styles";
import type { Conversation } from "../types";

/**
 * What a status indicator shows: an amber dot, a red dot, or a rippling ring.
 * A row with none shows nothing.
 */
export const STATUS_INDICATOR_STATES = [
  "needs_you",
  "failed",
  "working",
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
 * and filter reads it, so a change to the statuses changes only this. A row
 * that needs nothing, such as a done or archived one, shows none.
 */
export function statusIndicatorState(
  source: StatusIndicatorSource,
): StatusIndicatorState | undefined {
  // Planned statuses: needs_input is amber, failed is red, working ripples,
  // and idle, done, stopped, or archived shows nothing. Today a failed Turn
  // also reads as `needs_you`, so it is red unless an ask or a sign-in waits
  // on the viewer.
  if (source.archivedAt) return undefined;
  if (source.waitsOnViewer || source.awaitingAuthorization) return "needs_you";
  if (source.latestTurnFailed) return "failed";
  if (source.treeState === "needs_you") return "needs_you";
  if (source.treeState === "working" || source.turnActive) return "working";
  return undefined;
}

/** Say whether an indicator asks for the viewer: amber or red. */
export function needsViewer(state: StatusIndicatorState | undefined): boolean {
  return state === "needs_you" || state === "failed";
}

const LABELS: Record<StatusIndicatorState, string> = {
  failed: "Failed",
  needs_you: "Waiting on you",
  working: "Working",
};

// Amber and red are small solid dots. Working is a ring, 2px wider so its
// hole stays open and it stays on whole pixels, that sends a soft ripple
// out. Under reduced motion only the ring shows.
const DOT_CLASSES: Record<StatusIndicatorState, string> = {
  failed: "size-1.5 bg-dashboard-failed",
  needs_you: "size-1.5 bg-dashboard-needs-you",
  working:
    "relative size-2 border-[1.5px] border-dashboard-text-muted after:absolute after:-inset-[1.5px] after:rounded-full after:border after:border-dashboard-text-muted after:content-[''] after:animate-status-ripple motion-reduce:after:hidden",
};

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
      />
    </span>
  );
}
