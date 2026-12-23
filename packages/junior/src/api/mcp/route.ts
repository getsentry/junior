import type { AppContext } from "@/app/context-types";
import { authenticateMcpRequest, unauthorized } from "@/api/oauth/bearer";
import { resolveOAuthUrls } from "@/api/oauth/metadata";
import { handleMcpServerRequest } from "./server";

export async function handleMcpRequest(
  app: AppContext,
  request: Request,
): Promise<Response> {
  const urls = resolveOAuthUrls(request, "mcp", app.config.deployment.baseUrl);
  const viewer = await authenticateMcpRequest(app, request, urls);
  if (!viewer) return unauthorized(request, urls);
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  return await handleMcpServerRequest(request, {
    app,
    attachmentStorage: app.attachmentStorage,
    scopes: viewer.scopes,
    user: viewer.user,
  });
}
