import type { AppContext } from "@/app/context-types";
import {
  getMcpOAuthCallbackPath,
  getMcpOAuthClientMetadataPath,
} from "@/chat/mcp/oauth";
import { createClientMetadata } from "@/chat/mcp/oauth-provider";

export function GET(
  app: Pick<AppContext, "catalog" | "config">,
  provider: string,
): Response {
  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl || !app.catalog.getDefinition(provider)?.manifest.mcp) {
    return new Response("Not Found", { status: 404 });
  }
  return Response.json(
    {
      client_id: `${baseUrl}${getMcpOAuthClientMetadataPath(provider)}`,
      ...createClientMetadata(
        app,
        `${baseUrl}${getMcpOAuthCallbackPath(provider)}`,
      ),
    },
    { headers: { "cache-control": "public, max-age=3600" } },
  );
}
