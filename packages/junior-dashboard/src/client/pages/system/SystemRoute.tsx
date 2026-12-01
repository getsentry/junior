import { lazy, Suspense } from "react";
import { useLocation } from "react-router";

import { useConversationStatsData } from "../../api";
import {
  SystemOverviewRouteLoading,
  SystemRouteLoading,
} from "./SystemPageLayout";
import { normalizeSystemPath } from "./SystemPlugins";

const SystemPage = lazy(() =>
  import("./SystemPage").then((module) => ({
    default: module.SystemPage,
  })),
);

/** Render the System pages, starting the slow overview stats at once. */
export function SystemRoute() {
  // The query starts while the page chunk loads. The Suspense boundary lets
  // this route commit, which starts it.
  useConversationStatsData({
    enabled: normalizeSystemPath(useLocation().pathname) === "/system",
  });
  return (
    <Suspense fallback={<SystemRouteFallback />}>
      <SystemPage />
    </Suspense>
  );
}

/** Hold the System page layout while its chunk or the dashboard data loads. */
export function SystemRouteFallback() {
  if (normalizeSystemPath(useLocation().pathname) === "/system") {
    return <SystemOverviewRouteLoading />;
  }
  return (
    <SystemRouteLoading
      description="Runtime health, model usage, and loaded capabilities."
      label="Loading system"
      title="System"
      variant="overview"
    />
  );
}
