import { ChevronRight, Inbox } from "lucide-react";
import { Link, useLocation } from "react-router";

import { cn } from "../../styles";
import { useCurrentAnchor } from "./AnchorHeading";
import { usePaneBack, usePaneNavItems } from "./PaneNav";
import { NAV_PAGES } from "../../navPages";

type AreaItem = {
  anchor?: string;
  end?: boolean;
  detail?: string;
  isActive?(pathname: string): boolean;
  label: string;
  to: string;
};

export type Area = {
  items: AreaItem[];
  label: string;
  root: string;
};

function itemPage(item: AreaItem): string {
  return item.to.split("#")[0]!;
}

export function areaListsPages(area: Area): boolean {
  return !area.items.some(
    (item) => item.anchor && itemPage(item) === area.root,
  );
}

export const AREA_PAGE_PARAM = "page";

function itemActive(item: AreaItem, pathname: string): boolean {
  if (item.isActive) return item.isActive(pathname);
  if (item.end) return pathname === item.to;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

function areaItemHref(area: Area, item: AreaItem, phone: boolean) {
  return phone && item.to === area.root
    ? `${item.to}?${AREA_PAGE_PARAM}=1`
    : item.to;
}

export function AreaSidebar(props: { area: Area; phone?: boolean }) {
  const { pathname } = useLocation();
  const back = usePaneBack();
  const inboxCount = usePaneNavItems().find(
    (item) => item.key === "inbox",
  )?.count;
  const { area } = props;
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
          const active =
            !props.phone &&
            (item.anchor
              ? itemPage(item) === pathname && item.anchor === currentAnchor
              : itemActive(item, pathname));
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
