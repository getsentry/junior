export function cn(
  ...classes: Array<string | false | null | undefined>
): string {
  return classes.filter(Boolean).join(" ");
}

export const dashboardContainerClass = "mx-auto w-full min-w-0 max-w-screen-xl";

export const dashboardInlineLinkClass =
  "text-dashboard-text underline decoration-dashboard-border-heavy underline-offset-2 transition-colors hover:decoration-dashboard-text-muted";

export const dashboardInteractiveTextClass =
  "text-dashboard-text-muted hover:text-dashboard-text";

export const dashboardComposerSurfaceClass =
  "rounded-xl border border-dashboard-border-emphasis bg-dashboard-surface-raised shadow-[0_8px_32px_rgba(0,0,0,0.35)] transition-colors light:shadow-[0_4px_20px_rgba(0,0,0,0.12)]";

export const dashboardDisclosureChevronClass =
  "size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none";

export const dashboardSurfaceRadiusClass = "rounded-lg";

export const dashboardMessageCardClass =
  "rounded-lg border border-dashboard-border-emphasis bg-dashboard-surface-panel";

export const dashboardIconTileClass =
  "grid shrink-0 place-items-center rounded-md border border-dashboard-border bg-dashboard-fill-soft text-dashboard-text-muted";

export const dashboardCountClass = "tabular-nums text-dashboard-text-faint";
