/**
 * Own the remote MCP HTTP edge: discovery metadata, OAuth endpoints, the
 * Streamable HTTP route at `/api/mcp`, and the iOS app's universal links.
 */
import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import type { User } from "@sentry/junior-plugin-api";
import { imageResponse } from "@/api/images/response";
import { avatarParamsSchema } from "@/people/schema/person";
import { AVATAR_WIDTH } from "@/chat/identities/avatar";
import { readImage } from "@/chat/images/read";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { isAllowedDomain, parseEmail } from "@/chat/identities/trust";
import {
  IOS_APP_SITE_ASSOCIATION_PATH,
  iosAppSiteAssociation,
} from "./ios-app-links";
import { handleMcpAuthorize } from "./oauth/authorization";
import { authenticateMcpAccessToken } from "./oauth/grants";
import {
  MCP_AUTHORIZATION_SERVER_METADATA_PATH,
  MCP_AUTHORIZE_PATH,
  MCP_AVATAR_PATH,
  MCP_PATH,
  MCP_TOKEN_PATH,
  MCP_RESOURCE_METADATA_PATH,
  authorizationServerMetadata,
  protectedResourceMetadata,
  resolveMcpUrls,
  type McpUrls,
} from "./oauth/metadata";
import { MCP_ALL_SCOPES, type McpScope } from "./oauth/scopes";
import { handleMcpServerRequest } from "./server";
import type { McpState } from "./oauth/state";
import { handleMcpToken, mcpTokenBodyLimit } from "./oauth/token";

/** Host paths that the app forwards to the MCP handler. */
export const MCP_ROUTE_PATHS = [
  MCP_PATH,
  MCP_RESOURCE_METADATA_PATH,
  MCP_AUTHORIZATION_SERVER_METADATA_PATH,
  MCP_AUTHORIZE_PATH,
  MCP_TOKEN_PATH,
  MCP_AVATAR_PATH,
  IOS_APP_SITE_ASSOCIATION_PATH,
];

type McpHttpHandlerOptions = {
  /** The app's `allowedDomains`. */
  allowedDomains: readonly string[];
  app: AppContext;
  /** Attachment storage for messages that MCP clients send. */
  attachmentStorage: AttachmentStorage;
  /** Configured public origin. Unset allows only loopback request origins. */
  baseURL?: string | undefined;
  /** Conversation work queue. Stopping a Turn clears its queued work. */
  queue: ConversationWorkQueue;
  state: McpState;
};

/**
 * Return the RFC 6750 challenge that points clients to resource metadata.
 * A request that sent a token also gets `invalid_token`.
 */
function unauthorized(urls: McpUrls, sentToken: boolean): Response {
  const error = sentToken ? 'error="invalid_token", ' : "";
  return new Response(null, {
    status: 401,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": `Bearer ${error}resource_metadata="${urls.resourceMetadata}", scope="${MCP_ALL_SCOPES}"`,
    },
  });
}

function bearerToken(request: Request): string | undefined {
  const match = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1];
}

/** Create the fetch handler for every path in `MCP_ROUTE_PATHS`. */
export function createMcpHttpHandler(
  options: McpHttpHandlerOptions,
): (request: Request) => Response | Promise<Response> {
  const app = new Hono();
  const urls = (request: Request) => resolveMcpUrls(request, options.baseURL);

  app.get(MCP_RESOURCE_METADATA_PATH, (c) =>
    Response.json(protectedResourceMetadata(urls(c.req.raw))),
  );
  app.get(MCP_AUTHORIZATION_SERVER_METADATA_PATH, (c) =>
    Response.json(authorizationServerMetadata(urls(c.req.raw))),
  );
  app.get(IOS_APP_SITE_ASSOCIATION_PATH, () => iosAppSiteAssociation());
  app.get(MCP_AUTHORIZE_PATH, (c) =>
    handleMcpAuthorize({
      request: c.req.raw,
      state: options.state,
      urls: urls(c.req.raw),
    }),
  );
  app.post(MCP_TOKEN_PATH, mcpTokenBodyLimit, (c) =>
    handleMcpToken({ request: c.req.raw, state: options.state }),
  );
  // Personal tokens and dashboard sessions do not pass, because an MCP grant
  // is a separate consent.
  async function authenticate(
    request: Request,
  ): Promise<{ scopes: McpScope[]; user: User } | Response> {
    const requestUrls = urls(request);
    const token = bearerToken(request);
    const grant = token
      ? await authenticateMcpAccessToken({
          resource: requestUrls.resource,
          state: options.state,
          token,
        })
      : undefined;
    const email = grant ? parseEmail(grant.email) : undefined;
    const user =
      grant &&
      email &&
      isAllowedDomain(email.domain, {
        allowedDomains: options.allowedDomains,
        ifNoDomains: "deny",
      })
        ? await resolveViewerUser(options.app, grant.email)
        : undefined;
    if (!grant || !user) return unauthorized(requestUrls, token !== undefined);
    return { scopes: grant.scopes, user };
  }

  app.on(["GET", "POST", "DELETE"], MCP_PATH, async (c) => {
    const viewer = await authenticate(c.req.raw);
    if (viewer instanceof Response) return viewer;
    // The stateless transport has no session to stream or delete.
    if (c.req.method !== "POST") {
      return new Response(null, { status: 405, headers: { allow: "POST" } });
    }
    return await handleMcpServerRequest(c.req.raw, {
      app: options.app,
      attachmentStorage: options.attachmentStorage,
      queue: options.queue,
      scopes: viewer.scopes,
      user: viewer.user,
    });
  });
  // Tool results name photos by this path. Every MCP grant sees them, as
  // every signed-in dashboard viewer does.
  app.get(MCP_AVATAR_PATH, async (c) => {
    const viewer = await authenticate(c.req.raw);
    if (viewer instanceof Response) return viewer;
    // oxlint-disable-next-line junior/no-response-schema-parse -- Request input: the path params.
    const params = avatarParamsSchema.safeParse(c.req.param());
    const served = params.success
      ? await readImage(
          options.app,
          viewer.user,
          { ref: params.data.identityId, source: "avatar" },
          AVATAR_WIDTH,
        )
      : undefined;
    if (!served) return new Response(null, { status: 404 });
    return imageResponse(served, c.req.query("v") !== undefined);
  });

  return app.fetch;
}
