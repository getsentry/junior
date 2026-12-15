import { lazy, Suspense } from "react";
import { useLocation } from "react-router";

import { useThreadStatsData } from "../../api";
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

export function SystemRoute() {
  useThreadStatsData({
    enabled: normalizeSystemPath(useLocation().pathname) === "/system",
  });
  return (
    <Suspense fallback={<SystemRouteFallback />}>
      <SystemPage />
    </Suspense>
  );
}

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
