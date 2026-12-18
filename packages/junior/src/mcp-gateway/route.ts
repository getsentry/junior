import {
  handleMcpGatewayRequest,
  type McpGateway,
} from "@sentry/junior-mcp-gateway";
import type { AppContext } from "@/app/context-types";
import { authenticateMcpRequest, unauthorized } from "@/api/oauth/bearer";
import { resolveOAuthUrls } from "@/api/oauth/metadata";
import {
  actorLogContext,
  credentialContextForActor,
} from "@/chat/credentials/context";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { logException, withContext } from "@/chat/logging";
import { getMcpProviderErrorAttributes } from "@/chat/mcp/errors";
import { webActorFromUser } from "@/threads/web-input";
import { JUNIOR_VERSION } from "@/version";
import { gatewayAgentName } from "./agents";
import { type GatewayViewer, openProviderSession } from "./provider-session";
import { gatewaySkills } from "./skills";
import { gatewayToolLists } from "./tool-lists";

function createGateway(app: AppContext, viewer: GatewayViewer): McpGateway {
  const providers = app.catalog.getMcpProviders().map(({ manifest }) => ({
    displayName: manifest.displayName,
    name: manifest.name,
  }));
  return {
    connectUrl: `${getDashboardSettingsLink(app)}#identities`,
    onError: (error) =>
      void logException(error, "mcp_gateway.request.failed", {
        "app.mcp.client_id": viewer.clientId,
        ...getMcpProviderErrorAttributes(error),
      }),
    openSession: () => openProviderSession(app, viewer),
    providers,
    skills: gatewaySkills(app),
    toolLists: gatewayToolLists(app, viewer.actor.userId, providers),
    version: JUNIOR_VERSION,
  };
}

export async function handleGatewayRequest(
  app: AppContext,
  request: Request,
): Promise<Response> {
  const urls = resolveOAuthUrls(
    request,
    "gateway",
    app.config.deployment.baseUrl,
  );
  const viewer = await authenticateMcpRequest(app, request, urls);
  const agentName = viewer && gatewayAgentName(app, viewer.clientId);
  if (!viewer || !agentName) return unauthorized(request, urls);
  const actor = webActorFromUser(viewer.user);
  return await withContext(
    actorLogContext(actor, credentialContextForActor(actor)),
    async () =>
      await handleMcpGatewayRequest(
        request,
        createGateway(app, { actor, agentName, clientId: viewer.clientId }),
      ),
  );
}
