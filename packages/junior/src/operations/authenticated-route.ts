import type { PluginRouteMethod, User } from "@sentry/junior-plugin-api";

export interface AuthenticatedRoute {
  handler(request: Request, user: User): Promise<Response> | Response;
  method?: PluginRouteMethod | readonly PluginRouteMethod[];
  path: string;
}
