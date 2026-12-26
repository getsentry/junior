---
title: Route & Handler Surface
description: Public HTTP routes exposed by Junior runtime handlers.
type: reference
prerequisites:
  - /start-here/quickstart/
related:
  - /start-here/verify-and-troubleshoot/
---

## `@sentry/junior` (via `createApp()`)

The Hono app created by `createApp()` mounts a mix of root-level and `/api` routes.

Handled `GET` routes:

- `/`
- `/health`
- `/api/internal/heartbeat`
- `/_junior/connect/:link` (opens a personal sign-in link; the provider callback must finish in the same browser)
- `/api/oauth/callback/:provider`
- `/api/oauth/callback/mcp/:provider`

When `createApp({ dashboard })` mounts `@sentry/junior-dashboard`, the dashboard package owns `/`, `/conversations`, `/conversations/*`, `/locations`, `/locations/*`, `/people`, `/people/*`, `/system`, `/system/*`, `/_junior/dashboard/assets/*`, `/auth/login`, `/api/auth/*`, and the authenticated product API routes `/api/health`, `/api/runtime`, `/api/plugins`, `/api/plugins/*`, `/api/plugin-reports`, `/api/openapi.json`, `/api/skills`, `/api/skills/*`, `/api/threads`, `/api/threads/*`, `/api/locations`, `/api/locations/*`, `/api/people`, `/api/people/*`, `/api/config`, and `/api/me`; use `/health` for unauthenticated health checks. Plugin API routes are mounted under `/api/plugins/:plugin/*` and inherit auth. The dashboard also authenticates the ACP browser confirmation route.

Handled `POST` routes:

- `/api/internal/agent-dispatch`
- `/api/internal/turn/wakes`
- `/api/internal/plugin/tasks`
- `/api/webhooks/:platform` (Slack path is `/api/webhooks/slack`)

`GET`, `POST`, and `DELETE /api/acp` always expose ACP v1 Streamable HTTP.
When the app configures the dashboard, it also mounts the authenticated
`/_junior/acp/auth/:transactionId` browser route. Direct HTTP clients must
support ACP URL elicitation. Clients that launch a local command can use the
[stdio bridge](/reference/config-and-env/#clients-that-only-use-stdio).
After Google sign-in, the user confirms the account in the browser. On a
desktop, the browser returns a one-time code to the local bridge. The bridge
uses PKCE to redeem it. Remote users and direct HTTP clients enter a
verification code instead. Personal tokens do not grant access.
The bridge can [renew access and sign out](/reference/config-and-env/#connection-reuse).
ACP stores transport records and refresh token hashes in the configured `StateAdapter`.
Production Redis state supports requests from different app instances. Live
SSE requests still end at the deployment request limit. Clients must reconnect
and call `session/load` or `session/resume` after that limit. `session/load`
replays the messages, and `session/resume` does not.
A prompt can have text, resource links, and up to 10 PNG, JPEG, GIF, or WebP
images of 3 MB in total. During a prompt, ACP clients get each tool call with
its title and status, but not its output. A file that Junior sends arrives as a
link that needs a dashboard sign-in. `session/load` replays prompt images and
file links, but not tool calls.
`session/list` returns the user's active Threads that started through ACP.
Junior does not use the client's working directory, so a `cwd` filter does not
remove Threads from the list.

When the dashboard requires Google sign-in, Junior also exposes a
remote MCP server. `POST /api/mcp` serves stateless MCP Streamable HTTP.
`GET` and `DELETE /api/mcp` return `405` after authentication. Clients
authenticate with OAuth 2.1 and Client ID Metadata Documents through these
routes:

- `GET /.well-known/oauth-protected-resource/api/mcp`
- `GET /.well-known/oauth-authorization-server`
- `GET /api/mcp/oauth/authorize`
- `POST /api/mcp/oauth/token`
- `GET` and `POST /_junior/mcp/authorize/:authorizationId` (dashboard consent page)

Personal tokens do not grant MCP access. See [MCP Server](/operate/mcp-server/).

When the app also sets `mcpGateway`, Junior exposes a second MCP server at
`POST /api/mcp-gateway`, with its own OAuth routes:

- `GET /.well-known/oauth-protected-resource/api/mcp-gateway`
- `GET /.well-known/oauth-authorization-server/api/mcp-gateway/oauth`
- `GET /api/mcp-gateway/oauth/authorize`
- `POST /api/mcp-gateway/oauth/token`
- `GET` and `POST /_junior/mcp-gateway/authorize/:authorizationId` (dashboard consent page)

Only the agents in `mcpGateway.agents` can sign in, and a token of one MCP
server does not work on the other. See [MCP Gateway](/operate/mcp-gateway/).

A separate OAuth server signs in Junior's iOS app for the REST API
(`/api/*`). Its issuer is `<origin>/api/oauth`, with these routes:

- `GET /.well-known/oauth-authorization-server/api/oauth`
- `GET /api/oauth/authorize`
- `POST /api/oauth/token`
- `GET` and `POST /_junior/oauth/authorize/:authorizationId` (dashboard consent page)

The app asks for the resource `<origin>/api` and the scope `api`. Only the iOS
app can ask for this resource, and the MCP routes do not issue it. Its access token reads and writes
`/api/*` as the user, the same as the dashboard. It does not work on
`/api/mcp`, and an MCP token does not work on `/api/*`.

## Expected behavior

- Unknown routes return `404`.
- Queue callbacks validate queue topics and process Thread work or plugin
  background tasks.
- Webhook handler logs and surfaces non-success behavior for operators.

## Next step

Use [Verify & Troubleshoot](/start-here/verify-and-troubleshoot/) to validate these routes in your deployment. Inspect the exported TypeScript interfaces when integrating with the runtime.
