import { cn, dashboardSurfaceRadiusClass } from "../styles";

const CARD_SURFACE_CLASS =
  "border-transparent bg-dashboard-bg shadow-[0_1px_2px_rgb(0_0_0/0.06),0_1px_4px_rgb(0_0_0/0.04)] dark:bg-dashboard-fill-soft";
const OPEN_CARD_SURFACE_CLASS =
  "my-4 border-transparent bg-dashboard-bg shadow-[0_2px_6px_rgb(0_0_0/0.08),0_8px_24px_rgb(0_0_0/0.08)] md:-mx-2 dark:border-dashboard-border dark:bg-dashboard-fill-hover";

export function inboxCardClass(expanded: boolean): string {
  return cn(
    dashboardSurfaceRadiusClass,
    "min-w-0 list-none border [transition:margin_200ms,border-color_200ms,background-color_200ms,box-shadow_200ms,transform_150ms_cubic-bezier(0.22,1,0.36,1),transform-origin_150ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
    expanded ? OPEN_CARD_SURFACE_CLASS : CARD_SURFACE_CLASS,
    !expanded &&
      "relative isolate before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:transition-colors hover:before:bg-dashboard-fill-hover",
  );
}

export function inboxHeadGridClass(): string {
  return cn(
    "grid min-w-0 grid-cols-[0.5rem_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1.5 px-4 pt-3",
    dashboardSurfaceRadiusClass,
  );
}

export const INBOX_ROW_META_CLASS =
  "col-start-3 row-start-1 flex min-h-[1.375rem] items-center gap-2 text-xs tabular-nums text-dashboard-text-faint";

export function inboxRowButtonClass(expanded: boolean): string {
  return cn(
    dashboardSurfaceRadiusClass,
    "grid w-full min-w-0 cursor-pointer grid-cols-[0.875rem_minmax(0,1fr)_auto] items-start gap-x-3 border-0 bg-transparent px-4 py-3 text-left font-sans text-inherit transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus",
    expanded && "rounded-b-none hover:bg-dashboard-fill-hover",
  );
}

export const INBOX_ROW_DETAIL_CLASS =
  "grid min-w-0 border-t border-dashboard-border px-4 pt-4 pb-4 md:px-6";

export const INBOX_STACK_CLASS = cn(
  dashboardSurfaceRadiusClass,
  "grid min-w-0 list-none gap-1.5 bg-dashboard-fill-soft p-1.5",
);
