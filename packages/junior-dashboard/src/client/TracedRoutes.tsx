import { Suspense, useLayoutEffect, type ReactNode } from "react";
import {
  createRoutesFromChildren,
  matchRoutes,
  useLocation,
  useRoutes,
  type RouteMatch,
} from "react-router";

import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { nameRouteSpan } from "./sentry";

function routePattern(matches: RouteMatch[]): string {
  let pattern = "";
  for (const { route } of matches) {
    if (!route.path) continue;
    pattern = route.path.startsWith("/")
      ? route.path
      : `${pattern.replace(/\/\*?$/, "")}/${route.path}`;
  }
  return pattern || "/";
}

export function TracedRoutes(props: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const location = useLocation();
  const routes = createRoutesFromChildren(props.children);
  const element = useRoutes(routes, location);
  const matches = matchRoutes(routes, location);
  const pattern = matches ? routePattern(matches) : undefined;
  useLayoutEffect(() => {
    if (pattern) nameRouteSpan(pattern);
  }, [location.key, pattern]);
  return (
    <RouteErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={props.fallback}>{element}</Suspense>
    </RouteErrorBoundary>
  );
}
