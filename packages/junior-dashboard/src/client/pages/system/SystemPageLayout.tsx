import type { ReactNode } from "react";

import { agentNamePossessive } from "../../agentName";
import { PageRouteLoading } from "../../components/PageRouteLoading";
import type { PageContentSkeletonVariant } from "../../components/PageContentSkeleton";
import type { TimeRangeDays } from "../../components/controls/TimeRangeSelector";
import { PageHeader } from "../../components/layout/PageHeader";
import { PageLayout } from "../../components/layout/PageLayout";
import { Skeleton } from "../../components/ui/skeleton";
import { SystemActivityLoading } from "./SystemActivityLoading";
import { SystemNavigation } from "./SystemNavigation";

export const systemOverviewDefaultRange: TimeRangeDays = 30;

export function systemOverviewDescription(): string {
  return `A live read on ${agentNamePossessive()} runtime and model usage.`;
}

export function SystemPageLayout(props: { children: ReactNode }) {
  return (
    <SystemNavigation>
      <PageLayout>{props.children}</PageLayout>
    </SystemNavigation>
  );
}

export function SystemRouteLoading(props: {
  description: string;
  label: string;
  title: string;
  variant?: PageContentSkeletonVariant;
}) {
  return (
    <SystemNavigation>
      <PageRouteLoading {...props} />
    </SystemNavigation>
  );
}

export function SystemOverviewRouteLoading() {
  return (
    <SystemPageLayout>
      <PageHeader
        actions={<Skeleton className="h-7 w-45 max-md:w-full" />}
        description={systemOverviewDescription()}
        title="System"
      />
      <SystemActivityLoading range={systemOverviewDefaultRange} />
    </SystemPageLayout>
  );
}
