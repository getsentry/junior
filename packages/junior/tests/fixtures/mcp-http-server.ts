import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { http, HttpResponse } from "msw";
import {
  mcpServerResponse,
  type McpFakeTool,
  type McpJsonRpcMessage,
} from "../msw/handlers/mcp-handshake";
import { mswServer } from "../msw/server";

export function serveMcpServer(url: string, tools: readonly McpFakeTool[]) {
  const { hostname, origin, pathname } = new URL(url);
  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${pathname}`;
  const methods: string[] = [];
  let authorized = true;
  mswServer.use(
    http.get(url, () => new HttpResponse(null, { status: 405 })),
    http.post(url, async ({ request }) => {
      const message = (await request.clone().json()) as McpJsonRpcMessage;
      methods.push(message.method);
      if (!authorized) {
        return new HttpResponse(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }
      return await mcpServerResponse(request, hostname, tools);
    }),
    http.get(resourceMetadataUrl, () =>
      HttpResponse.json({ resource: url, authorization_servers: [origin] }),
    ),
    http.get(`${origin}/.well-known/oauth-authorization-server`, () =>
      HttpResponse.json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        client_id_metadata_document_supported: true,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      }),
    ),
  );
  return {
    methods,
    requireAuthorization: () => {
      authorized = false;
    },
  };
}

const REDIRECT_URL = "https://junior.example.test/oauth/callback";

export function oauthClientWithoutTokens(): OAuthClientProvider {
  let codeVerifier = "";
  return {
    redirectUrl: REDIRECT_URL,
    clientMetadata: {
      client_name: "junior-test",
      redirect_uris: [REDIRECT_URL],
    },
    clientInformation: () => ({ client_id: "test-client" }),
    tokens: () => undefined,
    saveTokens: () => {},
    redirectToAuthorization: () => {},
    saveCodeVerifier: (verifier) => {
      codeVerifier = verifier;
    },
    codeVerifier: () => codeVerifier,
  };
}
