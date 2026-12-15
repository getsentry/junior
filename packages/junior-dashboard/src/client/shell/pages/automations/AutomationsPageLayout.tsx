import type { ReactNode } from "react";
import { matchPath, useLocation } from "react-router";

import { PageContentSkeleton } from "../../../components/PageContentSkeleton";
import { PageHeader } from "../../../components/layout/PageHeader";
import { PageLayout } from "../../../components/layout/PageLayout";
import { SecondaryNavigation } from "../../../components/layout/SecondaryNavigation";
import { NAV_PAGES, navAreaPages } from "../../../navPages";

export function hasAutomationDetailsFrame(pathname: string): boolean {
  return (
    pathname === "/automations" ||
    Boolean(matchPath("/automations/runs", pathname)) ||
    Boolean(matchPath("/automations/:automationId/runs", pathname))
  );
}

const taskNavigationItems = [
  { ...NAV_PAGES.automations, end: true },
  ...navAreaPages(NAV_PAGES.automations.to),
];

function AutomationsNavigation(props: {
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <SecondaryNavigation
      ariaLabel="Automations navigation"
      className={props.className}
      items={taskNavigationItems}
    >
      {props.children}
    </SecondaryNavigation>
  );
}

export function AutomationsPageLayout(props: { children: ReactNode }) {
  const list = hasAutomationDetailsFrame(useLocation().pathname);
  return (
    <AutomationsNavigation
      className={
        list
          ? "grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]"
          : undefined
      }
    >
      {list ? (
        <div className="min-h-0">{props.children}</div>
      ) : (
        <PageLayout>{props.children}</PageLayout>
      )}
    </AutomationsNavigation>
  );
}

export function AutomationsRouteLoading(props: {
  description?: string;
  label: string;
  title: string;
}) {
  const list = hasAutomationDetailsFrame(useLocation().pathname);
  const content = (
    <>
      <PageHeader description={props.description} title={props.title} />
      <PageContentSkeleton label={props.label} variant="list" />
    </>
  );
  return list ? <PageLayout>{content}</PageLayout> : content;
}
