import type { PluginRouteMethod, User } from "@sentry/junior-plugin-api";

export type AuthenticatedRoute = {
  handler(request: Request, user: User): Promise<Response> | Response;
  method?: PluginRouteMethod | readonly PluginRouteMethod[];
  path: string;
};

function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

export function isAuthPath(
  pathname: string,
  routes: readonly AuthenticatedRoute[],
): boolean {
  const requestSegments = segments(pathname);
  return routes.some((route) => {
    const routeSegments = segments(route.path);
    for (const [index, pattern] of routeSegments.entries()) {
      if (pattern === "*") return true;
      const value = requestSegments[index];
      if (!value || (pattern !== value && !pattern.startsWith(":"))) {
        return false;
      }
    }
    return routeSegments.length === requestSegments.length;
  });
}
