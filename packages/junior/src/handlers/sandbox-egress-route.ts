import type { AppContext } from "@/app/context-types";
import {
  ALL as sandboxEgressProxyALL,
  isSandboxEgressRequest,
} from "@/handlers/sandbox-egress-proxy";
import { nameRequestRoute } from "@/chat/sentry-route-name";
import { SANDBOX_EGRESS_PROXY_PATH } from "@/chat/egress/proxy-path";

const SANDBOX_EGRESS_ROUTE = `${SANDBOX_EGRESS_PROXY_PATH}/<token>`;

export async function handleSandboxEgressRoute(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  request: Request,
  tracePropagationDomains: string[],
  next: () => Promise<void>,
): Promise<Response | void> {
  if (isSandboxEgressRequest(request)) {
    nameRequestRoute(request.method, SANDBOX_EGRESS_ROUTE);
    return await sandboxEgressProxyALL(app, request, {
      tracePropagation: { domains: tracePropagationDomains },
    });
  }
  await next();
}
