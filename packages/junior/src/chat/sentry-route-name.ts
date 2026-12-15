import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import * as Sentry from "@/chat/sentry";

type SentrySpan = Parameters<
  NonNullable<Sentry.NodeOptions["beforeSendSpan"]>
>[0];

const HTTP_ROUTE_ATTRIBUTE = "app.http.route";
const COMPOSED_HANDLER = "__COMPOSED_HANDLER";

export function nameRequestRoute(method: string, route: string): void {
  const activeSpan = Sentry.getActiveSpan();
  if (!activeSpan) return;
  const rootSpan = Sentry.getRootSpan(activeSpan);
  const name = `${method} ${route}`;
  Sentry.updateSpanName(rootSpan, name);
  rootSpan.setAttribute(HTTP_ROUTE_ATTRIBUTE, route);
  Sentry.getIsolationScope().setTransactionName(name);
}

function isMiddleware(handler: unknown): boolean {
  if (typeof handler !== "function") return false;
  const composed =
    COMPOSED_HANDLER in handler ? handler[COMPOSED_HANDLER] : undefined;
  return (typeof composed === "function" ? composed : handler).length >= 2;
}

export function routeNameMiddleware(): MiddlewareHandler {
  return async function routeName(c, next) {
    const route = matchedRoutes(c).find(
      ({ handler }) => !isMiddleware(handler),
    );
    if (route) nameRequestRoute(c.req.method, route.path);
    await next();
  };
}

export function promoteHttpRouteName(span: SentrySpan): void {
  const { attributes } = span;
  const route = attributes[HTTP_ROUTE_ATTRIBUTE];
  const method = attributes["http.request.method"];
  if (!span.is_segment || attributes["sentry.op"] !== "http.server") return;
  if (typeof route !== "string" || typeof method !== "string") return;
  const name = `${method} ${route}`;
  span.name = name;
  attributes["http.route"] = route;
  attributes["sentry.segment.name"] = name;
  delete attributes[HTTP_ROUTE_ATTRIBUTE];
}
