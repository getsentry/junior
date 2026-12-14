import { ChevronRight, Inbox } from "lucide-react";
import { Link, useLocation } from "react-router";

import { cn } from "../../styles";
import { useCurrentAnchor } from "./AnchorHeading";
import { usePaneBack, usePaneNavItems } from "./PaneNav";
import { NAV_PAGES } from "../../navPages";

/** One page in an area, such as "Users" in System, or a section of one. */
type AreaItem = {
  /**
   * The section's heading id, when the item is a section of the page in
   * `to`. A section of a listed page shows under that page's row.
   */
  anchor?: string;
  /** Match only this exact path, as for an area's first page. */
  end?: boolean;
  /** A second line, such as a repository's provider. */
  detail?: string;
  isActive?(pathname: string): boolean;
  label: string;
  to: string;
};

/**
 * A part of the dashboard outside the pane's destinations, such as Settings
 * or System.
 * Its pages list in the pane, like Android settings, so the pane is never
 * empty. The main pane shows the page that is picked.
 */
export type Area = {
  items: AreaItem[];
  label: string;
  /** The area's first page. On phones it shows the list instead. */
  root: string;
};

function itemPage(item: AreaItem): string {
  return item.to.split("#")[0]!;
}

/**
 * True when the area's first page is not a page of sections. A first page
 * of sections, such as Settings or the Memories Overview, shows itself on
 * phones, since the page is the list.
 */
export function areaListsPages(area: Area): boolean {
  return !area.items.some(
    (item) => item.anchor && itemPage(item) === area.root,
  );
}

/** On phones the root shows the list, so its own page opens with this. */
export const AREA_PAGE_PARAM = "page";

function itemActive(item: AreaItem, pathname: string): boolean {
  if (item.isActive) return item.isActive(pathname);
  if (item.end) return pathname === item.to;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/** Where a list row goes. On phones the root row opens its page. */
function areaItemHref(area: Area, item: AreaItem, phone: boolean) {
  return phone && item.to === area.root
    ? `${item.to}?${AREA_PAGE_PARAM}=1`
    : item.to;
}

/**
 * List an area's pages in the pane, under the way back to the row the
 * reader came from. On phones the same list is the area's first screen.
 */
export function AreaSidebar(props: { area: Area; phone?: boolean }) {
  const { pathname } = useLocation();
  const back = usePaneBack();
  const inboxCount = usePaneNavItems().find(
    (item) => item.key === "inbox",
  )?.count;
  const { area } = props;
  // Sections of the page that shows mark the one in view; pages mark the
  // one that shows.
  const currentAnchor = useCurrentAnchor(
    area.items.flatMap((item) =>
      item.anchor && itemPage(item) === pathname ? [item.anchor] : [],
    ),
  );
  const hasPages = area.items.some((item) => !item.anchor);
  return (
    <nav
      aria-label={area.label}
      className={cn(
        "grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] bg-dashboard-surface-panel",
        !props.phone && "border-r border-dashboard-border",
      )}
    >
      {/* The way out is the parent in a path to the area, with the Inbox
          count, which every pane keeps in view. On touch screens both links
          reach 44px into the padding, so the row keeps its look. */}
      <nav
        aria-label="Primary"
        className="flex min-w-0 items-center gap-2 px-3.5 pt-3.5 pb-2.5"
      >
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5 font-display text-lg font-medium leading-tight tracking-tight">
          <Link
            className="relative min-w-0 rounded text-dashboard-text-muted no-underline transition-colors hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-dashboard-focus pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:right-0 pointer-coarse:after:-left-3.5 pointer-coarse:after:h-11 pointer-coarse:after:-translate-y-1/2"
            to={back.to}
          >
            <span className="block truncate">{back.label}</span>
          </Link>
          <span aria-hidden="true" className="text-dashboard-text-faint">
            /
          </span>
          <h2 className="m-0 shrink-0 text-dashboard-text">{area.label}</h2>
        </div>
        {inboxCount ? (
          <Link
            aria-label={`Inbox, ${inboxCount} waiting`}
            className="relative inline-flex shrink-0 items-center gap-1 rounded-md font-sans text-xs font-medium tabular-nums text-dashboard-text-muted no-underline hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:-right-3.5 pointer-coarse:after:h-11 pointer-coarse:after:w-[max(calc(100%+0.875rem),2.75rem)] pointer-coarse:after:-translate-y-1/2"
            to={NAV_PAGES.inbox.to}
          >
            <Inbox aria-hidden="true" size={11} strokeWidth={2.2} />
            {inboxCount}
          </Link>
        ) : null}
      </nav>
      <ul className="thin-scrollbar m-0 grid min-h-0 content-start gap-0.5 overflow-y-auto px-1.5 pb-4">
        {area.items.map((item) => {
          // On phones the list is its own screen, so nothing is picked.
          const active =
            !props.phone &&
            (item.anchor
              ? itemPage(item) === pathname && item.anchor === currentAnchor
              : itemActive(item, pathname));
          // Sections under a page row step in, so they read as its parts.
          const nested = Boolean(item.anchor) && hasPages;
          return (
            <li className="list-none" key={item.to}>
              <Link
                aria-current={
                  active ? (item.anchor ? "location" : "page") : undefined
                }
                className={cn(
                  "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-2 font-sans no-underline transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus",
                  props.phone ? "py-3" : "py-2 comfortable:py-2.5",
                  nested && "py-1.5 pl-5",
                  active
                    ? "bg-dashboard-accent/[0.12] text-dashboard-accent-text"
                    : "text-dashboard-text hover:bg-dashboard-fill-hover",
                )}
                to={areaItemHref(area, item, Boolean(props.phone))}
              >
                <span className="grid min-w-0 gap-0.5">
                  <span
                    className={cn(
                      "truncate",
                      nested ? "text-xs" : "text-sm",
                      active ? "font-semibold" : "font-medium",
                    )}
                  >
                    {item.label}
                  </span>
                  {item.detail ? (
                    <span className="truncate text-xs text-dashboard-text-muted">
                      {item.detail}
                    </span>
                  ) : null}
                </span>
                {props.phone ? (
                  <ChevronRight
                    aria-hidden="true"
                    className="text-dashboard-text-faint"
                    size={16}
                  />
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
