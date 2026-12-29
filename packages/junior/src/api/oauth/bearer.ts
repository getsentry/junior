import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  isAllowedDomain,
  isAllowedEmail,
  parseEmail,
} from "@/chat/identities/trust";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { authenticateMcpAccessToken } from "./grants";
import { OAUTH_SERVERS, type OAuthUrls } from "./metadata";
import type { McpScope } from "@/operations/mcp-scopes";

export function unauthorized(request: Request, urls: OAuthUrls): Response {
  const error = bearerToken(request) ? 'error="invalid_token", ' : "";
  const scope = OAUTH_SERVERS[urls.server].scopes.join(" ");
  return new Response(null, {
    status: 401,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": `Bearer ${error}resource_metadata="${urls.resourceMetadata}", scope="${scope}"`,
    },
  });
}

function bearerToken(request: Request): string | undefined {
  const match = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1];
}

export async function authenticateMcpRequest(
  app: Pick<AppContext, "config" | "sql" | "state">,
  request: Request,
  urls: OAuthUrls,
): Promise<{ clientId: string; scopes: McpScope[]; user: User } | undefined> {
  const token = bearerToken(request);
  const grant = token
    ? await authenticateMcpAccessToken({
        resource: urls.resource,
        state: app.state,
        token,
      })
    : undefined;
  const email = grant ? parseEmail(grant.email) : undefined;
  if (
    !grant ||
    !email ||
    !isAllowedDomain(email.domain, {
      allowedDomains: app.config.trust.allowedDomains,
      ifNoDomains: "deny",
    }) ||
    !isAllowedEmail(email.email, app.config.trust.allowedEmails)
  ) {
    return undefined;
  }
  const user = await resolveViewerUser(app, grant.email);
  return user && { clientId: grant.clientId, scopes: grant.scopes, user };
}
