---
title: Config & Environment
description: Required and optional environment variables for the Junior runtime.
type: reference
summary: Look up core runtime, dashboard, sandbox, and createApp configuration without plugin-specific setup.
prerequisites:
  - /start-here/quickstart/
related:
  - /extend/
  - /concepts/security-and-authority/
  - /operate/security-hardening/
---

## Core runtime

| Variable                                    | Required    | Purpose                                                                                                                                                                     |
| ------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SLACK_SIGNING_SECRET`                      | Yes         | Verifies Slack request signatures.                                                                                                                                          |
| `SLACK_BOT_TOKEN` or `SLACK_BOT_USER_TOKEN` | Yes         | Posts thread replies and calls Slack APIs.                                                                                                                                  |
| `REDIS_URL`                                 | Yes         | Runtime state, locks, and durable background task records. Vercel Queues only deliver wakeups.                                                                              |
| `DATABASE_URL`                              | Yes         | Standard Neon/Vercel Postgres URL for Junior SQL records and reporting. The database needs the pgvector and pg_trgm extensions.                                             |
| `JUNIOR_DATABASE_DRIVER`                    | No          | SQL client driver for Junior records: `neon` or `postgres`. Defaults to `neon`; set `postgres` for local Postgres or node-postgres deployments.                             |
| `JUNIOR_SQL_STATEMENT_TIMEOUT_MS`           | No          | PostgreSQL runtime statement timeout in milliseconds. Defaults to `30000` (30 seconds); set `0` to disable. This does not limit `junior upgrade` migrations.                |
| `JUNIOR_CONVERSATION_WORK_ENABLED`          | No          | Operational kill switch for queue processing and heartbeat recovery. Defaults to `true`; set `false` to acknowledge wakes without running or recovering Thread work.        |
| `JUNIOR_CACHE_WARMING_ENABLED`              | No          | Operational kill switch for [prompt cache warming](#prompt-cache-warming). Defaults to `true`; set `false` to stop storing requests and drop queued warmups.                |
| `JUNIOR_IDLE_COMPACTION_ENABLED`            | No          | Operational kill switch for [compaction on idle](#prompt-cache-warming). Defaults to `true`; set `false` to warm large idle Threads instead of compacting them.             |
| `JUNIOR_SECRET`                             | Yes         | Signs internal queue/callback payloads and sandbox egress actor context.                                                                                                    |
| `JUNIOR_ENCRYPTION_KEYS`                    | Yes         | Keys that encrypt stored provider credentials, as comma-separated `<id>:<key>` entries. See [Encryption keys](#encryption-keys).                                            |
| `JUNIOR_ENCRYPTION_KEY_ID`                  | Conditional | Id of the key for new values. Required when `JUNIOR_ENCRYPTION_KEYS` has more than one key.                                                                                 |
| `JUNIOR_BOT_NAME`                           | No          | Name Junior goes by, such as in the dashboard and its system prompt. The build reads it. Defaults to `junior`. `juniorNitro({ botName })` overrides it.                     |
| `JUNIOR_BOT_SLACK_NAME`                     | No          | Slack bot username. The build reads it. Defaults to the bot name. `juniorNitro({ botSlackName })` overrides it. Set it when the Slack username differs from the bot name.   |
| `AI_MODEL`                                  | No          | Model for every agent Turn. Also the fallback for `AI_FAST_MODEL`. Defaults to `anthropic/claude-opus-5.5`.                                                                 |
| `AI_REASONING_LEVEL`                        | No          | Main-agent reasoning level: `none`, `low`, `medium`, `high`, or `xhigh`. Defaults to `high`.                                                                                |
| `AI_FAST_MODEL`                             | No          | Faster model for lightweight tasks and classification passes. Defaults to `openai/gpt-6-luna`.                                                                              |
| `AI_GUARDIAN_MODEL`                         | No          | Model for Guardian action review. Defaults to `openai/gpt-6-luna`.                                                                                                          |
| `AI_DECISION_MODEL`                         | No          | Decision model for passive reply routing in subscribed threads, `searchTools`, memory recall, related work, and `ctx.reranker`. Uses the AI SDK decision API. Defaults to `typesafe-ai/jev`. |
| `AI_EMBEDDING_MODEL`                        | No          | Embedding model for vector retrieval, such as memory recall. Defaults to `openai/text-embedding-3-small`; memory stores 1024- or 1536-dimensional vectors.                  |
| `AI_VISION_MODEL`                           | No          | Describes images sent to Junior when `AI_MODEL` is text-only. Defaults to `openai/gpt-5.6-sol` when absent; an explicitly empty value disables it.                          |
| `AI_WEB_SEARCH_MODEL`                       | No          | Override for the `webSearch` tool model. Defaults to `openai/gpt-6-luna`; does not fall through to `AI_MODEL`.                                                              |
| `AI_TRANSCRIPTION_MODEL`                    | No          | Model for the `transcribeAudio` tool. Defaults to `elevenlabs/scribe-v2`. It must accept an ElevenLabs `sourceUrl`, and the storage must be internet-reachable.             |
| `AI_REFUSAL_FALLBACK_MODEL`                 | No          | Model that continues an agent Turn when `AI_MODEL` refuses it, for example after a provider safety block. Unset by default: a refusal ends the Turn.                        |
| `SANDBOX_VCPUS`                             | No          | Legacy fallback for sandbox vCPUs and the build-time snapshot command. Prefer `createApp({ sandbox: { vcpus } })` for runtime sandboxes. Each vCPU provides 2 GB of memory. |
| `VERCEL_SANDBOX_KEEPALIVE_MS`               | No          | Stops a sandbox this long after its last activity, and extends it by this duration on each tool acquire. Disabled when unset or `0`; `600000` (10 minutes) is recommended for production Vercel deployments.        |
| `JUNIOR_BASE_URL`                           | No          | Main base URL for callback and authorization URLs.                                                                                                                          |
| `JUNIOR_STATE_KEY_PREFIX`                   | No          | Optional namespace prepended to all state-adapter keys, locks, and queues. Use separate prefixes when sharing one Redis database across environments.                       |
| `CRON_SECRET` or `JUNIOR_SCHEDULER_SECRET`  | Conditional | Bearer token for the internal heartbeat route; use `CRON_SECRET` with Vercel Cron, or `JUNIOR_SCHEDULER_SECRET` for a non-Vercel heartbeat caller.                          |
| `JUNIOR_TIMEZONE`                           | No          | Default IANA timezone when Junior does not know a person's timezone, such as for schedules and Calendar tools. Defaults to `America/Los_Angeles`.                           |
| `AI_GATEWAY_API_KEY`                        | No          | Fallback AI Gateway auth when Vercel OIDC is unavailable (local/CI/non-Vercel hosts). On Vercel, prefer project OIDC so usage attributes to the project.                    |
| `BLOB_STORE_ID`                             | Conditional | Vercel Blob store for durable Thread attachments, saved files, and published public images. Vercel sets this when an OIDC-enabled Blob store is connected to the project.   |
| `BLOB_READ_WRITE_TOKEN`                     | Conditional | Static Vercel Blob credential when OIDC is unavailable. Vercel sets this for a token-connected store.                                                                       |
| `JUNIOR_ATTACHMENT_STORAGE_PROVIDER`        | No          | Object storage for attachments, saved files, and public images: `vercel-blob`, `s3`, or `memory`. Defaults to `vercel-blob`. Use `memory` only for tests.                   |
| `JUNIOR_S3_ENDPOINT`                        | Conditional | Base URL of an S3-compatible API, such as `http://localhost:7070`. Required when the provider is `s3`.                                                                      |
| `JUNIOR_S3_BUCKET`                          | Conditional | Private bucket for attachment objects. Required when the provider is `s3`.                                                                                                  |
| `JUNIOR_S3_ACCESS_KEY_ID`                   | Conditional | S3 access key ID. Required when the provider is `s3`.                                                                                                                       |
| `JUNIOR_S3_SECRET_ACCESS_KEY`               | Conditional | S3 secret access key. Required when the provider is `s3`.                                                                                                                   |
| `JUNIOR_S3_REGION`                          | No          | S3 signing region. Defaults to `us-east-1`.                                                                                                                                 |
| `JUNIOR_QUEUE_API_URL`                      | No          | Vercel Queues API base URL, such as `http://127.0.0.1:3100`. Use it only to point the queue client at a local queue server for development or tests.                        |

For Vercel deployments, create a private Blob store and connect it to the
project before using `sendFiles` or `publishImage`. Prefer an OIDC connection.
It supplies `BLOB_STORE_ID` and uses Vercel's short-lived OIDC credential. Use
`BLOB_READ_WRITE_TOKEN` for local development, CI, non-Vercel hosts, or as a
fallback. See [Deploy to Vercel](/start-here/deploy-to-vercel/#configure-attachment-storage).

Set `JUNIOR_ATTACHMENT_STORAGE_PROVIDER=s3` to store attachments in an
S3-compatible service instead of Vercel Blob. Junior uses path-style URLs, such
as `<endpoint>/<bucket>/<key>`. Keep the bucket private. Junior serves public
images through its own route. Attachments stored with one provider are not
visible after you change to another provider.

`JUNIOR_ATTACHMENT_STORAGE_PROVIDER=memory` keeps objects in process memory.
Junior loses them when the process stops, and each process has its own copy.
Do not use it for a deployed app.

`JUNIOR_QUEUE_API_URL` sends queue API calls to a local server instead of
Vercel Queues. Junior then sends a placeholder token and does not get a Vercel
OIDC token. The local server is `startLocalVercelQueueServer` in
`packages/junior/src/chat/queue/local-server.ts`. It keeps messages in memory
and pushes each one to its callback route. In `nitro dev`, the
`@sentry/junior/nitro` module starts this server and sets the variable, unless
the variable is already set. Do not set this variable for a deployed app.
`createApp({ queue: { apiUrl } })` sets the same URL in code. It wins over
the variable.

`createApp({ aiGateway: { apiKey } })` sets the AI Gateway API key in code.
It wins over `AI_GATEWAY_API_KEY`. Vercel OIDC still wins over both.

Junior applies `JUNIOR_SQL_STATEMENT_TIMEOUT_MS` through PostgreSQL `statement_timeout`. Junior sends the limit when each connection starts, but some proxies, such as Neon's, drop it. Thus `junior upgrade` also sets the limit as a default of the app's role, with `ALTER ROLE CURRENT_USER SET statement_timeout`. PostgreSQL applies a role default when a session starts. The limit then holds on every driver and connection pooler, and for every session of that role, such as a `psql` session with the same user. After you change the variable, run `junior upgrade` to apply the new value.

`junior upgrade` turns off the limit for its own connections, because schema migrations can take longer.

To turn off the limit, set `JUNIOR_SQL_STATEMENT_TIMEOUT_MS=0` and run `junior upgrade`. The upgrade then resets the role default. If you reset the role default yourself with `ALTER ROLE ... RESET statement_timeout`, the next `junior upgrade` sets it again, unless the variable is `0`.

Guardian action review sends the configured Guardian model a bounded review request with
hook-adjusted semantic input (starting from validated tool arguments and
excluding hook-injected environment values), current actor and destination
context, and bounded user, assistant, tool-call, and tool-result evidence using
the Codex Guardian transcript selection rules. Guardian defaults to
`openai/gpt-6-luna`; set `AI_GUARDIAN_MODEL` to override it. Input and output
payloads from this review are excluded from telemetry.

Generate `JUNIOR_SECRET` with Node, then store the generated value in every environment that runs the same app:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Use one stable value per deployment. Rotating it invalidates pending internal queue callbacks and sandbox actor context signed with the previous value.

## Encryption keys

Junior encrypts stored provider credentials with AES-256-GCM. The keys are separate from `JUNIOR_SECRET`, so you can rotate them on their own schedule. Each stored value records the id of the key that encrypted it.

Generate a key and give it an id, such as the month you made it:

```bash
node -e "console.log('2026-11:' + require('node:crypto').randomBytes(32).toString('base64url'))"
```

Set the result as `JUNIOR_ENCRYPTION_KEYS`. With one key, `JUNIOR_ENCRYPTION_KEY_ID` is optional. Junior does not start when a key is not 32 bytes, an id repeats, or `JUNIOR_ENCRYPTION_KEY_ID` is not in the list.

To rotate a key:

1. Add the new key to `JUNIOR_ENCRYPTION_KEYS`. Keep `JUNIOR_ENCRYPTION_KEY_ID` on the old id, and deploy. All instances can now read values that the new key encrypts.
2. Set `JUNIOR_ENCRYPTION_KEY_ID` to the new id, and deploy. New values use the new key. Junior saves a credential again with the new key when it reads or refreshes it.
3. Keep the old key for at least 30 days.
4. Remove the old key. Credentials that Junior did not use in that period read as missing, and users must connect them again.

## Dashboard auth

If you mount `@sentry/junior-dashboard`, set these browser-auth variables:

| Variable               | Required | Purpose                                                               |
| ---------------------- | -------- | --------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`     | Yes      | Google OAuth client ID.                                               |
| `GOOGLE_CLIENT_SECRET` | Yes      | Google OAuth client secret.                                           |
| `BETTER_AUTH_SECRET`   | No       | Optional override for dashboard cookies. Defaults to `JUNIOR_SECRET`. |

Dashboard auth requires at least one [allowed domain](#allowed-domains). Set these optional policy variables when you prefer environment-managed dashboard authorization:

| Variable                              | Required | Purpose                                                                           |
| ------------------------------------- | -------- | --------------------------------------------------------------------------------- |
| `JUNIOR_DASHBOARD_TRUSTED_ORIGINS`    | No       | Comma-separated or JSON array of Better Auth trusted origins.                     |
| `JUNIOR_DASHBOARD_MOCK_CONVERSATIONS` | No       | Set to `true` to replace Thread API responses with local/demo visual-QA fixtures. |

For local/demo dashboard visual QA, set `JUNIOR_DASHBOARD_MOCK_CONVERSATIONS=true` to replace Thread API responses with sample fixtures.

## Push notifications

Set both keys to turn on Web Push notifications for dashboard replies.
See [Dashboard](/operate/dashboard/#configure-push-notifications).

| Variable                      | Required    | Purpose                                                                                                                                 |
| ----------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `JUNIOR_WEB_PUSH_PUBLIC_KEY`  | Conditional | VAPID public key. Required for push notifications.                                                                                      |
| `JUNIOR_WEB_PUSH_PRIVATE_KEY` | Conditional | VAPID private key. Required for push notifications.                                                                                     |
| `JUNIOR_WEB_PUSH_SUBJECT`     | No          | `mailto:` or `https:` contact for push services. Defaults to the public base URL (`JUNIOR_BASE_URL`, else the Vercel URL) when it is `https:`. Notifications stay off with an `http:` URL. |

Set the three APNs keys to send push notifications to the Junior iOS app. Create a token-based (`.p8`) key for Apple Push Notifications in your Apple Developer account.

| Variable                  | Required    | Purpose                                                                  |
| ------------------------- | ----------- | ------------------------------------------------------------------------ |
| `JUNIOR_APNS_KEY_ID`      | Conditional | ID of the APNs key. Required for iOS push notifications.                 |
| `JUNIOR_APNS_TEAM_ID`     | Conditional | Apple Developer team ID. Required for iOS push notifications.            |
| `JUNIOR_APNS_PRIVATE_KEY` | Conditional | Contents of the `.p8` key file. Required for iOS push notifications.     |
| `JUNIOR_APNS_TOPIC`       | No          | Bundle ID of the iOS app. Defaults to `io.sentry.junior`.                |

## Artifacts

Set a domain to serve artifacts at `<slug>.<domain>` behind dashboard sign-in. Point a wildcard DNS record and the wildcard domain at the app. Needs the dashboard and a public base URL. Set a repository too, to give the agent the tools that create and publish artifacts.

| Variable                  | Required | Purpose                                                                          |
| ------------------------- | -------- | -------------------------------------------------------------------------------- |
| `JUNIOR_ARTIFACTS_DOMAIN` | No       | Domain whose subdomains serve artifacts, such as `junior-artifacts.dev`. Unset turns artifact hosting off. |
| `JUNIOR_ARTIFACTS_REPOSITORY` | No | https git URL of the repository that holds artifact source, one branch per artifact. Unset turns the artifact tools off. |

On Vercel, add Routing Middleware that checks the artifact session at the edge, before the CDN cache answers a request for an artifact's files. Put this in `proxy.ts`:

```ts
export { default } from "@sentry/junior/artifacts-proxy";
```

and this in `vercel.json`:

```json
{
  "proxy": { "entrypoint": "proxy.ts", "matcher": ["/_a/:path*"] }
}
```

## Build-time snapshot warmup

The scaffolded build runs `junior snapshot create` on every deploy, so:

- `REDIS_URL` must be available during build.
- `VERCEL_OIDC_TOKEN` must be available during build (via Vercel OIDC settings).

| Variable                               | Required | Purpose                                                                              |
| -------------------------------------- | -------- | ------------------------------------------------------------------------------------ |
| `SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS` | No       | Maximum cached age for snapshots with floating dependencies. Defaults to seven days. |
| `SANDBOX_SNAPSHOT_REBUILD_EPOCH`       | No       | Operator-controlled value that forces a new snapshot profile when changed.           |

## Sandbox credential egress

If enabled plugins use host-managed credentials inside Vercel Sandbox, Junior forwards registered provider domains through its credential egress proxy. The proxy verifies each Vercel-signed sandbox request and requires a signed actor context before it injects credentials lazily.

The egress proxy verifies Vercel-signed Sandbox OIDC tokens per request to authenticate the sandbox VM; actor authorization comes from the forwarding-route context signed with `JUNIOR_SECRET` and bound to that VM session. No separate audience, project, or team env vars are required for the proxy.

| Variable          | Required    | Purpose                                                                      |
| ----------------- | ----------- | ---------------------------------------------------------------------------- |
| `JUNIOR_BASE_URL` | Conditional | Public URL for the credential egress proxy, unless Vercel URL envs cover it. |

## Plugin environment variables

Provider credentials and other plugin-specific variables live on each plugin setup page under [Extend](/extend/). Keep this page limited to core runtime configuration.

## Thread metadata

After each completed Turn, Junior updates the summary of the Thread and
its embedding. Search, the dashboard, unfurls, and MCP read them. This is
always on and costs one fast-model call and one embedding per completed Turn.

## Event embeddings

`searchThreadEvents` matches the words of a query in Thread
history. After each completed Turn, Junior stores the search words of up to
2,000 events that have none, so word searches in long Threads stay fast.
This needs no provider call and is always on.

To also match by meaning, enable event embeddings:

```ts
const { app } = await createApp({
  eventEmbeddings: { enabled: true },
});
```

After each completed Turn, Junior embeds up to 256 of the newest events that
have no embedding, with the model in `AI_EMBEDDING_MODEL`. This costs one
embedding call per 32 events. `junior chat` enables it.

## Experimental features

Unstable product surfaces opt in through `createApp({ experimental })`, the same
pattern used by frameworks such as Next.js. Features default off, may change
without a stable migration path, and should stay unset in production unless you
are deliberately dogfooding them. There is no environment-variable opt-in.

```ts
import { createApp } from "@sentry/junior";

const { app } = await createApp({
  experimental: {
    // Reply to non-mention messages in Slack threads Junior already joined.
    // Off by default. Without this, Junior only replies to explicit @mentions
    // and event notifications in those threads.
    "passive-routing": true,
    // Operator tools such as runOperatorSql. They read and write the app
    // database directly and skip Thread privacy checks. Enable them only
    // on isolated deployments, such as Previews behind deployment protection.
    "operator-tools": true,
    // Per-user customization text, edited on the dashboard Settings page or
    // with the saveUserCustomization tool. Junior adds it to each Turn of
    // that user as <user-customization>.
    "user-customization": true,
    // Slack code channels. Junior can move long work from a public channel
    // to its own code channel. Needs the `code_channels:manage` scope.
    "code-channels": true,
  },
});
```

`passive-routing` turns on replies to non-mention messages in threads Junior
already joined. Leave it unset in production unless you are testing that path.

`code-channels` gives a root Turn in a public Slack channel the
`openCodeChannel` tool. The tool asks Slack to make a
[code channel](https://docs.slack.dev/ai/slack-code/) for the work, and starts
a new Thread there with the task. Slack posts a card in the origin Slack
thread. In the code channel, every message goes to that Thread, with no
mention. Junior posts its replies at the top level. When a person writes in a
Slack thread there, Junior replies in that thread. A code channel stays
bound to its Thread when the flag turns off.

When someone mentions Junior at the top level of a public code channel that
Junior did not make, Junior takes the channel and starts a Thread there. While
a Turn runs, the channel shows that Junior is working. After the Turn, it
shows that Junior waits for an answer or is done. When the Thread has pull
requests, Junior adds a tab for each one, puts their repositories in the
context bar, and sets the pull request status of the channel.
`closeCodeChannel` posts a summary and archives the channel.

Child agents are always on: every app gives the model `startAgent`,
`messageAgent`, `listAgents`, `stopAgent`, and `archiveAgent`.
`experimental.subagents` was removed; remove it from your config, because
Junior rejects unknown experimental keys.

Guardian is always on. `experimental["guardian-agent"]` was removed; remove it
from your config, because Junior rejects unknown experimental keys.

A child agent is a Task by default: only its parent gives it work. The model
can start a Thread instead, a child agent that people can open and message
directly. A parent can have at most 8 child agents with open work, Tasks and
Threads alike. The model can archive a finished child agent with `archiveAgent`.

A stopped Thread gives its child agents no new work: its `messageAgent`
calls return `noted` and start nothing, and its `startAgent` calls fail.

By default, a child agent of the root Thread and its child agents can
start their own child agents, and the level below cannot start more. Set
`limits.maxAgentDepth` to change how many levels of child agents can start
their own. `0` lets only the root Thread start child agents.

Each event automation can start at most 10 runs in a rolling minute. Set
`limits.eventAutomationRunLimit.maxRuns` to change the count. Set
`limits.eventAutomationRunLimit.windowMs` to change the window, in ms. For
example, `eventAutomationRunLimit: { maxRuns: 100, windowMs: 3_600_000 }`
allows 100 runs per hour. When an automation reaches the limit, Junior blocks it, sends
its creator a direct message, and reports a warning issue to Sentry.

A Thread can run at most 25 automated turns in any hour, such as turns
that events, automations, or child agent results start. This works like a rate
limit: it counts the turns that ended in the last hour. At the limit, it holds
that input until a person writes, so a runaway loop stops. Steady work stays
under the rate, so it never reaches the limit. Set
`limits.automatedTurnLimit.maxTurns` to change the count, and
`limits.automatedTurnLimit.windowMs` to change the window, in ms.

An event, such as a check result on a watched pull request, waits 30 seconds
for more events before it wakes its agent, so events that arrive close
together share one turn. Set `limits.eventWaitMs` to change the wait, in ms.
`0` wakes the agent at once.

Each turn can spend at most $100 of model cost and make at most 1,000 tool
calls, including later execution slices of the turn. A Code Mode script counts
as one tool call, however many tools it calls. Set
`limits.maxTurnCostUsd` (whole USD) or `limits.maxToolCallsPerTurn` to change
these numbers. When a turn reaches a limit, Junior blocks its next tool call
and tells the model to reply with what it finished and what is left. A child
agent sends that reply to its parent as its result. If the model calls more
tools after that, the turn fails with an execution-limit error.

## Remote ACP

Connect an Agent Client Protocol (ACP) client to your Junior deployment.
The deployment needs [dashboard authentication](#dashboard-auth) with Google.
Use an account the deployment allows. Personal tokens do not grant ACP access.

Choose the connection your client supports.

- **Streamable HTTP** — If the client supports ACP v1 Streamable HTTP and can
  show a sign-in URL and code (URL elicitation), set the endpoint to
  `https://junior.example.com/api/acp`. Replace the host with your deployment
  host. Open the sign-in link, enter the code, and sign in with Google.
- **Local command (stdio)** — If the client can start a local process, use
  [the stdio bridge](#clients-that-only-use-stdio). It handles the HTTP
  connection and can open the sign-in page for you.

To check the connection, start a session and send a short prompt. If the
client shows a model picker, expect one entry with the bot name. You can
select it again. Junior chooses the underlying model.

### Clients that only use stdio

If your client lists Junior in an ACP registry, select it there. Otherwise,
set the agent command to `npx --yes @sentry/junior acp` or `junior acp` if
you already have the CLI. For clients with separate fields, use these values.

| Installation                       | Executable                                           | Arguments in order              |
| ---------------------------------- | ---------------------------------------------------- | ------------------------------- |
| Node.js with npm                   | `npx`                                                | `--yes`, `@sentry/junior`, `acp` |
| Junior CLI on your `PATH`          | `junior`                                             | `acp`                           |
| Source checkout after `pnpm install` | Absolute path to `packages/junior/scripts/junior-acp` | None                            |

On first use, clients with ACP terminal authentication can start setup for
you. If the client does not offer setup, run `junior acp setup` on the machine
that runs the agent, then reconnect the client. With npm, use this command.

```sh
npx --yes @sentry/junior acp setup
```

Enter your deployment URL, such as `https://junior.example.com`, or the full
endpoint URL. Use HTTPS except for a local test server. On a desktop, open
the link on the same computer. Sign in with Google, check the account, and
select **Connect**. Your browser returns to the bridge on `127.0.0.1`.
You do not need to type a code.

Over SSH or on a machine without a desktop, enter the code from the client
or terminal in your browser. To use this method on any machine, run
`junior acp setup --device-code`. Older deployments also ask for a code.

Junior saves the endpoint in `~/.config/junior/acp-url` after sign-in succeeds.
To change it, run setup again and reconnect.

To override the saved endpoint for one launch, append `--url` and the full
endpoint URL to the agent command, or set `JUNIOR_ACP_URL` in the process
environment. The flag takes priority. The bridge ignores project `.env` files.

If you need to sign in again, look for the link in your client. If the client
lacks URL elicitation, the bridge opens the sign-in page. For code sign-in,
look for the code in a desktop notification or `~/.config/junior/acp-bridge.log`.
Keep this file private.

### Connection reuse

The bridge shares one background process per endpoint across local clients.
The process stops after 12 idle hours. The next launch uses your saved sign-in.
After an upgrade, reconnect clients that used the old process.

The bridge saves credentials in a file that only your user can read in
`~/.config/junior`. If you set `XDG_CONFIG_HOME`, the bridge uses
`$XDG_CONFIG_HOME/junior` for all its files. Keep these files private.

Junior renews access automatically during use. Each renewal replaces the
one-hour access credential and the refresh token. Sign in again after 30 days
without an accepted prompt. Background checks do not extend this period.
If you signed in before the upgrade, sign in once when the old connection expires.

To revoke access for all local clients that share this endpoint, run
`junior acp logout`. If you use a different endpoint, run
`junior acp logout --url https://junior.example.com/api/acp` with its URL.
The bridge keeps the saved endpoint. To connect again, use your client's
sign-in command or run `junior acp setup`.

### Protocol support

Every Junior app exposes `GET`, `POST`, and `DELETE` at `/api/acp`. The stdio
bridge reconnects when a live stream ends during a prompt.

Junior does not support client MCP servers. ACP requires agents to support
stdio MCP servers, so Junior does not meet that part of ACP. Junior never runs
a command from a client and does not connect to client HTTP or SSE MCP servers.
The `junior acp` command removes all `mcpServers` entries, including their
credentials, before it sends a request to Junior. Direct HTTP clients should
send an empty `mcpServers` list. Junior ignores entries in that list and does
not store them.

ACP stores connection, authorization, refresh, and stream records in the
configured `StateAdapter`. Production Redis state lets requests reach different
app instances. It does not need process affinity. Memory state remains local to
one process. A live SSE request ends at the deployment request limit. A client
that opens the session stream again gets the rest of a prompt in progress. Each
stream has one reader. A new GET for the same stream replaces the earlier one,
which closes before it delivers more messages. Run `pnpm acp:local` in this
repository for a loopback test with the official ACP SDK client. ACP remains a
pre-stable surface.

## MCP gateway

`createApp({ mcpGateway: { agents } })` turns on the
[MCP gateway](/operate/mcp-gateway/) at `/api/mcp-gateway`. Each entry of
`agents` is the name of an agent and its client ID, which must be an `https`
URL. Only these agents can sign in. The gateway is off when the option is
unset, and there is no environment variable for it.

```ts title="server.ts"
const { app } = await createApp({
  mcpGateway: {
    agents: {
      "Claude Code": "https://claude.ai/oauth/claude-code-client-metadata",
    },
  },
});
```

## Allowed domains

`createApp({ allowedDomains })` is one list of domains for Slack and the
dashboard. When the option is unset, Junior reads `JUNIOR_ALLOWED_DOMAINS`, a
comma-separated or JSON array of domains. It is optional, but we recommend it.
Junior logs a warning at startup when it is empty and
[`allowedEmails`](#allowed-emails) is unset.

```ts title="server.ts"
const { app } = await createApp({
  allowedDomains: ["example.com"],
  plugins,
});

export default app;
```

- **Slack:** Junior starts work from a mention or DM only when the email of the
  author's Slack profile is on an allowed domain. Slack verifies that email.
  Junior drops other messages and does not reply. Passive thread replies, slash
  commands, and Slack actions are not checked yet. Bots have no profile email.
  To let a bot start work, add its Slack user ID to
  `slack.allowedBotUserIds`.
- **Dashboard:** Google sign-in accepts only Google Workspace accounts on an
  allowed domain. Junior checks the verified `hd` claim of the Google ID token,
  not the email. With one domain, Junior also sends it to Google as the `hd`
  hint. With more domains, it sends `hd=*`, so Google shows only Workspace
  accounts. Dashboard auth requires at least one domain.
- **Guardian:** [Guardian](/concepts/security-and-authority/guardian/) treats
  servers under these domains as your own, so the agent can sign in to them. It
  judges other servers by their name.

When this list is empty and `allowedEmails` is unset, every person in the Slack
workspace can use Junior. A bot still needs its Slack user ID in
`slack.allowedBotUserIds`.

The old `dashboard.allowedGoogleDomains` option and
`JUNIOR_DASHBOARD_GOOGLE_DOMAINS` variable were removed. Junior fails at
startup when either is set, so a stale config cannot silently allow everyone.

`operator-tools` adds `runOperatorSql` to non-public Threads. The tool
runs one SQL statement against the app database and returns up to 200 rows.
Each call uses its own database connection, which is closed afterwards, so
session commands such as `BEGIN` or `SET` do not affect the app.
It can write data and it skips every Thread privacy check, so the Agent
can read private Threads with it. Never enable it in production. Use it
on an isolated deployment whose database is a disposable copy, and choose that
deployment in app code, for example:

```ts
const { app } = await createApp({
  experimental: {
    "operator-tools":
      process.env.VERCEL_ENV === "preview" &&
      process.env.JUNIOR_PREVIEW_OPERATOR === "true",
  },
});
```

## Allowed emails

Set `createApp({ allowedEmails })` to limit Junior to specific people. It is
optional, and it has no environment variable. When `allowedDomains` is also set,
a person must match both lists.

```ts title="server.ts"
const { app } = await createApp({
  allowedDomains: ["example.com"],
  allowedEmails: ["ana@example.com", "ben@example.com"],
  plugins,
});
```

Junior checks the list for Slack mentions, DMs, and Inbox item cards, for Google
sign-in, and for each dashboard and MCP request. It checks an ACP connection at
sign-in and at refresh. It also checks the authors of plugin events, such as
GitHub comments. A person with no verified email is not allowed. An empty list
allows nobody. Bots in `slack.allowedBotUserIds` do not need an email.

The dashboard and MCP still need at least one domain in `allowedDomains`. The
list does not change Guardian.

After you remove a person and deploy:

- Slack can use an earlier result for up to 5 minutes.
- An open ACP connection works until it expires, for up to 24 hours. An open
  artifact session also works until it expires.
- The person's Automations and push notifications continue.

The list does not apply to passive thread replies, which need the experimental
`passive-routing` feature, or to Slack link previews of public Threads.

## Models

Without overrides, Junior runs every agent Turn on Claude Opus 5.5 with high reasoning. Keep this default unless the app needs different behavior.

To override it, pass `modelId` to `createApp()`, or set `AI_MODEL`. Set `AI_REASONING_LEVEL` to change the reasoning level. Pass auxiliary model ids on the same `createApp()` options object. App config overrides the model env settings.

```ts
const { app } = await createApp({
  modelId: "anthropic/claude-opus-5.5",
  decisionModelId: "typesafe-ai/jev",
  fastModelId: "openai/gpt-6-luna",
  guardianModelId: "openai/gpt-6-luna",
  embeddingModelId: "openai/text-embedding-3-small",
  webSearchModelId: "openai/gpt-6-luna",
  imageGenerationModelId: "openai/gpt-image-2",
  transcriptionModelId: "elevenlabs/scribe-v2",
  visionModelId: "openai/gpt-5.6-sol",
});
```

Set the Memory model with `createApp({ memory: { modelId } })`. See [Memory](/operate/memory/).

## Prompt cache warming

A model's prompt cache expires a fixed time after the last read. When a person
replies after that time, the next turn writes the full history to the cache
again. Junior keeps the cache of an idle Thread warm when a warmup is
likely to cost less than that write.

- Junior warms only models whose cache has a fixed TTL that a read refreshes:
  `anthropic/` and `alibaba/` models (5 minutes) and `openai/` models (30
  minutes). The model's cache write must cost more than a cache read, and the
  cached prefix must be at least 50K tokens. It does not warm models that use a thinking budget, because the
  budget adds output tokens to each warmup.
- When a turn ends, Junior stores the last model request in the `StateAdapter`.
  Junior deletes it when the first model request of the next turn starts, when
  warmups stop, or after 55 minutes (110 minutes while a child agent of the
  Thread still runs).
- A delayed queue message sends the same request with a one-token output limit
  before the cache expires. Junior sends the next warmup only while the chance
  that the person replies soon is high enough to pay for it. Junior compares
  plans of one or more warmups in a row, so it also warms when the person
  usually replies a few TTLs later. The needed chance is the same for each
  warmup. Only replies in the first 55 minutes count, so for a 30-minute cache
  the chance is a low estimate. While a child agent runs, its result usually
  starts the next Turn later, so replies in the first 110 minutes count.
- Junior learns that chance from the reply gaps of idle periods. A period with
  no reply in 55 minutes counts as no reply. Junior keeps separate gaps for
  Turns that a person started and Turns that an event or automation started,
  and for the first, second to third, and later Turns of a Thread. This
  applies to the gaps of each Thread too. Until Junior has recorded 20
  gaps for a group, it sends no warmups for that group.
- On the first heartbeat with warming on, Junior fills each empty group
  from the stored Turns of the last 30 days. It uses the same rules as the
  gaps that it records after a turn. It reads the newest Threads first
  for up to 60 seconds, and keeps the gaps that it found in that time. After
  30 days, it does this again for each group that is empty.
- While a tool runs, the running agent warms the cache with the same cost
  model. The chance comes from recorded tool waits: the time from a model
  request that ended with tool calls to the next request. Junior records only
  waits of 2 minutes or more, because shorter waits do not change a decision.
  When the run ends while a tool runs, the wait counts as no return. Until it
  has recorded 20 waits, it sends no tool wait warmups. Warmups stop when
  the next request starts or the run ends.
- A warmup that misses the cache ends warming for its idle period and sends a
  Sentry warning. When 10 of the last 20 warmups of a provider miss or fail,
  Junior stops warming for that provider for 30 minutes and sends a Sentry
  error.
  A failure that the provider says to retry, such as an overload, stops only
  its own idle period and does not count.
- `JUNIOR_CACHE_WARMING_ENABLED=false` turns warming off. Junior stores no
  requests and drops warmups that are already in the queue. The default is
  `true`.
- Compaction on idle: when the cached prefix is at or above the idle
  compaction mark (50% of the context window), a warmup first looks
  for a background summary that is ready. When it finds one, it takes the
  cheapest of three options: warm the full prefix, swap the summary in, or
  stop. A swap replaces the history and warming stops for that idle period.
  A likely quick return warms first and swaps at a later warmup. The returning
  turn reads a much smaller prefix, but it gets a summary in place of
  history that it would have kept in that turn, which can make an answer
  worse. When no summary is ready, or a turn runs, Junior warms as usual.
  A request that is too large to store for warmups gets no warmups. It
  still gets one check for a ready summary, which swaps it in or stops.
  `JUNIOR_IDLE_COMPACTION_ENABLED=false` turns this off. The default is
  `true`.
- While warming is on, Junior sends model requests with the short cache
  retention, so `PI_CACHE_RETENTION` does not change it. With
  `JUNIOR_CACHE_WARMING_ENABLED=false`, Pi's retention applies again.

Warmups show in Sentry as `gen_ai.chat` spans with `gen_ai.prompt.name` set to
`junior.cache_warmup`, and as `cache_warming.*` logs. Their cost is added to the
cost of the Thread. The `app.cache_warming.trigger` log attribute is
`idle` or `tool_wait`. A warmup that compacted on idle has the skip reason
`compacted_on_idle`, and one that chose to stop has `idle_compaction_stopped`.
`app.cache_warming.idle_compaction` is `applied`, `deferred` (warmed), or
`stopped`, with the expected cost of each option in
`app.cache_warming.compact_cost_micro_usd`, `warm_cost_micro_usd`, and
`stop_cost_micro_usd`.

The System page shows cache warming in two panels. **Cache warming** shows the
daily savings from Junior's database. **Cache health** reads the last 24 hours
or 7 days from Junior's own Sentry telemetry: the prompt cache write share of
agent calls, full rewrites, warmups, idle period outcomes, and breaker changes.
It reads the project of `SENTRY_DSN` in the `SENTRY_ORG_SLUG` org with
`SENTRY_READ_TOKEN`, an internal integration token with **Issue & Event** read
access. Without them, the panel names the setting to add.

## Install-wide config defaults

Pass `configDefaults` to `createApp()` to set provider defaults across all conversations:

```ts
import { createApp } from "@sentry/junior";

const { app } = await createApp({
  configDefaults: {
    "sentry.org": "sentry",
    "github.org": "myorg",
    "github.repo": "myorg/myrepo",
  },
});
```

Keys should be registered plugin config keys. Junior retains unregistered defaults but warns at startup because they usually indicate missing plugin wiring. Values that Junior sets for a Slack channel or a Space take precedence, and a Space's value wins over a channel's.

## Sandbox configuration

Pass sandbox sizing to `createApp()`. Each vCPU provides 2 GB of memory, so this creates 8 GB runtime sandboxes:

```ts
import { createApp } from "@sentry/junior";

const { app } = await createApp({
  sandbox: {
    vcpus: 4,
  },
});
```

The app setting takes precedence over `SANDBOX_VCPUS`. A Workspace recipe vCPU count takes precedence over both for sandboxes of that Workspace. Snapshot warmup runs before `createApp()`, so `junior snapshot create` still reads `SANDBOX_VCPUS` when its build sandbox also needs explicit sizing.

Pass `sandbox.egressTracePropagationDomains` when sandboxed commands should keep Sentry trace context across sandbox network egress:

```ts
import { createApp } from "@sentry/junior";

const { app } = await createApp({
  sandbox: {
    egressTracePropagationDomains: ["sentry.io", "*.sentry.io"],
  },
});
```

Configured non-provider domains receive trace-header transforms without requiring credential proxying.

Entries may be exact domains or leading wildcard domains. The wildcard form matches subdomains, not the apex domain, so include both forms when needed.

## Verification

- Validate required variables exist in deployment environment.
- Redeploy after variable changes.
- Run one end-to-end Slack thread action per enabled integration.

## Next step

Use [Plugin Auth & Context](/reference/runtime-commands/) to verify plugin auth and target-context behavior after env changes, then monitor with [Observability](/operate/observability/).
