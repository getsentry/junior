import { createContext, useContext, type ReactNode } from "react";

import {
  SegmentedNav,
  SiblingPageLink,
  type SegmentedNavItem,
} from "../SegmentedNav";
import {
  cn,
  dashboardContainerClass,
  dashboardInteractiveTextClass,
} from "../../styles";
import { SecondaryNavigationPortal } from "./DashboardChrome";

export type SecondaryNavigationItem = SegmentedNavItem;

export const PaneLinksContext = createContext<{
  paneOpen: boolean;
  zen: boolean;
} | null>(null);

export function SecondaryNavigation(props: {
  ariaLabel: string;
  className?: string | undefined;
  children: ReactNode;
  items: SecondaryNavigationItem[];
  listedInPane?: boolean;
  opensOnPhone?: boolean;
}) {
  const pane = useContext(PaneLinksContext);
  const listed = pane !== null && props.listedInPane === true;
  const desktopLinks = !listed || (!pane?.paneOpen && !pane?.zen);
  const menuLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      "rounded-lg px-3 py-3 pl-6 font-sans text-sm font-medium no-underline transition-colors",
      isActive
        ? "bg-dashboard-accent/[0.1] text-dashboard-accent-text"
        : cn("hover:bg-dashboard-fill-faint", dashboardInteractiveTextClass),
    );

  return (
    <div className={cn("min-w-0", props.className)}>
      <SecondaryNavigationPortal
        desktop={
          desktopLinks ? (
            <div
              className={cn(dashboardContainerClass, "min-w-0 px-4 md:px-8")}
            >
              <SegmentedNav
                ariaLabel={props.ariaLabel}
                items={props.items}
                toolbar={pane !== null}
              />
            </div>
          ) : null
        }
        mobile={
          <nav
            aria-label={props.ariaLabel}
            className="mt-3 grid gap-1 border-t border-dashboard-border pt-3"
          >
            {props.items.map((item) => (
              <SiblingPageLink
                className={menuLinkClass}
                item={item}
                key={item.to}
              />
            ))}
          </nav>
        }
      />
      {listed && !props.opensOnPhone ? null : (
        <div className="border-b border-dashboard-border px-4 pt-2 sm:px-8 md:hidden">
          <SegmentedNav ariaLabel={props.ariaLabel} fill items={props.items} />
        </div>
      )}
      {props.children}
    </div>
  );
}
