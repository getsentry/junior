import { EVAL_OAUTH_ORIGIN, evalOAuthHandlers } from "./handlers/eval-oauth";
import {
  EVAL_MCP_AUTH_ORIGIN,
  EVAL_MCP_NO_AUTH_ORIGIN,
  evalMcpAuthHandlers,
} from "./handlers/eval-mcp-auth";
import { allowsLiveTestHttpHost } from "../../../junior-testing/src/http";
import { githubApiHandlers } from "./handlers/github-api";
import { mcpClientMetadataHandlers } from "./handlers/mcp-client-metadata";
import { setupServer } from "msw/node";
import { slackApiHandlers } from "./handlers/slack-api";
import { slackWebhookHandlers } from "./handlers/slack-webhooks";
import { workloadIdentityHandlers } from "./handlers/workload-identity";

const EVAL_MCP_AUTH_HOSTNAME = new URL(EVAL_MCP_AUTH_ORIGIN).hostname;
const EVAL_MCP_NO_AUTH_HOSTNAME = new URL(EVAL_MCP_NO_AUTH_ORIGIN).hostname;
const EVAL_OAUTH_HOSTNAME = new URL(EVAL_OAUTH_ORIGIN).hostname;

const HOST_HTTP_FIXTURE_ALLOWLIST = new Set([
  "files.slack.com",
  "slack.com",
  EVAL_MCP_AUTH_HOSTNAME,
  EVAL_MCP_NO_AUTH_HOSTNAME,
  EVAL_OAUTH_HOSTNAME,
]);

const AI_GATEWAY_HOSTNAME = "ai-gateway.vercel.sh";

declare module "vitest" {
  export interface ProvidedContext {
    // Evals call the live AI Gateway. Junior's tests refuse a gateway request
    // that no fixture answers, so it fails at once instead of waiting on a
    // real model.
    liveAiGateway?: boolean;
  }
}

/** Fail a request that no handler answers, unless its host may go live. */
export function enforceUnhandledExternalRequestFailure(
  request: Request,
  options: { liveAiGateway: boolean },
): void {
  const url = new URL(request.url);
  if (
    allowsLiveTestHttpHost(url.hostname, {
      juniorBaseUrl: process.env["JUNIOR_BASE_URL"],
    }) &&
    !HOST_HTTP_FIXTURE_ALLOWLIST.has(url.hostname)
  ) {
    if (options.liveAiGateway || url.hostname !== AI_GATEWAY_HOSTNAME) {
      return;
    }
    // MSW answers with a thrown Response. A 401, like the gateway's answer to
    // the test key, is not retried, so the model call fails at once.
    throw Response.json(
      {
        error: {
          type: "authentication_error",
          message: `[HTTP MOCK] Junior tests refuse the live AI Gateway: ${request.method} ${request.url}`,
        },
      },
      { status: 401 },
    );
  }

  throw new Error(
    `[HTTP MOCK] Unhandled external request: ${request.method} ${request.url}`,
  );
}

export const mswServer = setupServer(
  ...slackApiHandlers,
  ...slackWebhookHandlers,
  ...evalMcpAuthHandlers,
  ...evalOAuthHandlers,
  ...githubApiHandlers,
  ...mcpClientMetadataHandlers,
  ...workloadIdentityHandlers,
);
