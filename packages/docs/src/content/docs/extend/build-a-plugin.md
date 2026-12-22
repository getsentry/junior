---
title: Build a Plugin
description: Package a Junior provider integration with a manifest, optional skills, and runtime dependency declarations.
type: tutorial
summary: Create a plugin package that Junior can bundle, validate, and load at runtime.
prerequisites:
  - /extend/
related:
  - /concepts/skills-and-plugins/
  - /concepts/security-and-authority/credentials-and-oauth/
  - /extend/workload-identity/
  - /cli/check/
---

Build a plugin when an integration needs a reviewed manifest for provider domains, credentials, OAuth, MCP endpoints, runtime dependencies, or bundled provider skills.

Use local `app/plugins` while iterating in one app. Publish an npm package when more than one app or team should use the integration.

## Package layout

Manifest-only plugins use a data-only package:

```text title="Plugin package"
my-junior-plugin/
├── package.json
├── plugin.yaml
└── skills/
    └── my-provider/
        └── SKILL.md
```

The package must include the manifest and skills in `package.json`:

```json title="package.json"
{
  "name": "@acme/junior-my-provider",
  "type": "module",
  "files": ["plugin.yaml", "skills"]
}
```

Use a JavaScript plugin factory instead of `plugin.yaml` when the package needs
runtime hooks.

## Minimal manifest

A plugin can be manifest-only:

```yaml title="plugin.yaml"
name: my-provider
description: Internal workflow bundles
```

Add credential, MCP, API header, command env, and runtime dependency declarations only when the provider needs them.

## Provider manifest

Provider integrations should declare the authority surface in the manifest instead of hiding it in skill instructions:

```yaml title="plugin.yaml"
name: my-provider
description: My provider integration

credentials:
  type: oauth-bearer
  domains:
    - api.my-provider.example
  auth-token-env: MY_PROVIDER_AUTH_TOKEN
  auth-token-placeholder: host_managed_credential

oauth:
  client-id-env: MY_PROVIDER_CLIENT_ID
  client-secret-env: MY_PROVIDER_CLIENT_SECRET
  authorize-endpoint: https://my-provider.example/oauth/authorize
  token-endpoint: https://my-provider.example/oauth/token

mcp:
  url: https://api.my-provider.example/mcp
```

This lets Junior validate and load the provider surface before a turn starts.
Bundled skills are discovered from the package `skills/` directory; they are
not listed inside `plugin.yaml`.

To reach a service behind Google Cloud or Azure identity, such as Identity-Aware
Proxy, declare a `workload-identity` credential instead. Junior mints a
short-lived token from its Vercel OIDC token. See
[Workload Identity Credentials](/extend/workload-identity/).

### Placeholders

Junior adds a credential only to a Sandbox request that asks for one. A tool
asks by sending the placeholder from its auth env var, such as
`Authorization: Bearer host_managed_credential`. A placeholder contains
`host_managed_credential`, or equals `auth-token-placeholder`.

- A request without the placeholder goes upstream with no credential.
- A request that carries its own credential, such as a test login or a
  browser cookie, keeps it.
- A request from a browser, such as Chromium driven by Playwright, gets no
  credential. Junior detects it by its `Sec-Fetch-Site` header.

When your tools send no credential, such as `curl` with no auth header, set
`tools-send-no-credential: true`. Junior then adds the credential to requests
that carry none, except browser requests.

### Pre-registered MCP OAuth clients

Junior registers itself as an OAuth client when an MCP server asks a user to
authorize. An authorization server without dynamic client registration can
identify Junior by its Client ID Metadata Document instead, at
`<JUNIOR_BASE_URL>/api/oauth/client-metadata/mcp/<plugin-name>`. Junior uses
it when the server supports it and `JUNIOR_BASE_URL` is an `https` URL. For
servers that support neither, declare `mcp.oauth-client` with the client that
you registered:

```yaml title="plugin.yaml"
env-vars:
  MY_PROVIDER_MCP_CLIENT_ID:
  MY_PROVIDER_MCP_CLIENT_SECRET:

mcp:
  url: https://api.my-provider.example/mcp
  oauth-client:
    client-id-env: MY_PROVIDER_MCP_CLIENT_ID
    client-secret-env: MY_PROVIDER_MCP_CLIENT_SECRET
    scope: my-provider.readonly
    authorize-params:
      access_type: offline
```

Set the client redirect URI to
`<JUNIOR_BASE_URL>/api/oauth/callback/mcp/<plugin-name>`. Junior requests
`scope` instead of the scopes that the MCP server advertises. Use it to keep a
plugin read-only. `authorize-params` adds provider-specific parameters to the
authorization URL. Do not declare both `mcp.auth` and `mcp.oauth-client`.

### Guardian review of MCP tools

Guardian reviews each MCP tool call before it runs. A server's own tool
annotations do not change that, because a server can mark a write as
read-only. List the tools that have no effect, such as search and fetch, by
their exact remote names:

```yaml title="plugin.yaml"
mcp:
  url: https://api.my-provider.example/mcp
  guardian:
    skipReview:
      - search
      - fetch
```

Calls of a listed tool skip review. Junior reviews every other tool, also one
that the server adds or renames. When the plugin sets `mcp.allowed-tools`,
each listed tool must be in it or in `mcp.wrapped-tools`.

When you trust the provider to mark its tools correctly, set
`mcp.trust-read-only-hints: true` (`trustReadOnlyHints` in TypeScript). Then
each tool that the server marks `readOnlyHint: true`, and not
`destructiveHint: true`, skips review, and a service account may call it. You
do not list read tools, so a read tool that the provider adds or renames keeps
working. Set it only for a provider that you trust: when the server marks a
write as read-only, Junior does not review that write.

### Service accounts

Per-user OAuth is the default. A plugin can also let Junior use one shared
provider account, often a bot, for people who have not connected their own
account. This account usually has fewer permissions than a person.

Use the `accounts` block to say which accounts Junior may use. The service
account lists exactly the tools that it may call:

```yaml title="plugin.yaml"
mcp:
  url: https://api.my-provider.example/mcp
  allowed-tools:
    - search
    - fetch
    - create-page

accounts:
  service-account:
    tools:
      - search
      - fetch
```

- `accounts.service-account.tools` lists the MCP tools that the shared
  account may call. Each tool must be in `mcp.allowed-tools` or
  `mcp.wrapped-tools`. Junior calls MCP servers from the host, so it checks
  each tool call against this list. With `mcp.trust-read-only-hints`, the
  shared account may also call each tool that the server marks read-only, so
  list only its writes. Leave out `service-account` when the plugin has no
  service account.
- `accounts.user-oauth` is `true` by default. Set it to `false` when people
  must not use their own accounts. Then Junior uses only the service account,
  never asks a person to connect, and ignores connections that people already
  made. Junior hides the MCP tools that the service account does not list. Until
  an admin connects the account, the plugin is not available.
  `user-oauth: false` requires `service-account`.
- You cannot use `service-account` with `mcp.auth` or `mcp.oauth-client`.
- `mcp.guardian.audience` tells Guardian who can read what the MCP tools
  write: `internal` when only people in your organization can read it, or
  `world`. Without it, Guardian counts the audience as `world`.
- In plugin code, `guardian.tools` can give one remote MCP tool, by the exact
  name that the server lists, its own target and decision from its input,
  such as the team of a write. Its answer wins over `mcp.guardian.audience`.
- Junior rejects unknown keys in `accounts`, so a typo cannot change which
  accounts Junior uses.

A plugin with a top-level `oauth` block and `oauth-bearer` credentials, and
no `mcp`, lists operations instead of tools. An operation is the `operation`
name that the plugin's host code passes to `ctx.egress.fetch`:

```yaml title="plugin.yaml"
credentials:
  type: oauth-bearer
  domains:
    - api.my-provider.example

oauth:
  client-id-env: MY_PROVIDER_CLIENT_ID
  client-secret-env: MY_PROVIDER_CLIENT_SECRET
  authorize-endpoint: https://my-provider.example/oauth/authorize
  token-endpoint: https://my-provider.example/oauth/token
  scope: read upload

accounts:
  user-oauth: false
  service-account:
    operations:
      - my-provider.upload
```

- `auth-token-env` is optional when the plugin has `oauth`. Leave it out
  when only host code calls the provider: then there is no env token
  fallback and no Sandbox placeholder.
- Junior adds the service account's token only to `ctx.egress.fetch` calls
  that name a listed operation. Commands in the sandbox name no operation,
  so they never get the service account.
- Junior refreshes the token when the provider returns `expires_in` and a
  refresh token. A token without `expires_in` does not expire. If the
  provider rejects the refresh, Junior removes the account, and an admin
  must connect it again.
The declaration has no effect until a Junior admin connects the account. In
the dashboard, open **Admin**, find the plugin under **Service accounts**, and
click **Connect**. Sign in as the account that Junior uses, not as yourself.
The same card shows who connected the account and lets an admin disconnect it.
For a plugin with a top-level `oauth` block, add
`<base URL>/api/service-accounts/<plugin>/callback` as a redirect URI in the
provider's OAuth app first.

If the dashboard is not available, an operator can use the CLI on a machine
with a browser and the deployment `REDIS_URL`:

```bash
junior service-account connect my-provider
junior service-account status my-provider
junior service-account disconnect my-provider
```

The CLI uses a loopback redirect URI on a random port. Use it only with a
provider that accepts that redirect URI.

When the account is connected, Junior uses it only for an actor who has not
connected their own account, and only for the tools or operations that it
lists.
Other requests ask the actor to connect their own account, as before. An
actor's own connection always wins. Everyone who can talk to Junior can read what the
service account can read, so give that account only the access that all of
them may have.

### Review context

Use `review-context` to tell action review where the plugin's writes go. For
example, say which content people outside the organization can read. Junior
adds the review context of each plugin to the action review system prompt,
sorted by plugin name, so the prompt stays the same between reviews. The agent
does not see it, and it never grants authority.

```yaml title="plugin.yaml"
name: my-provider
review-context: Pages in the Docs space are published on the public website.
```

An install can set or change it with
`defineJuniorPlugins(..., { manifests: { "my-provider": { reviewContext } } })`.

### Domain audience

Action review counts data that a Sandbox command sends to an unknown host as
public. Set `domains-audience: internal` when only people in your
organization can read what requests to the plugin's `domains` send, such as
an API that only takes your organization's own key. Then a command that
queries the service with private data, such as a customer's email, is not a
leak.

```yaml title="plugin.yaml"
name: my-provider
domains:
  - api.my-provider.example
domains-audience: internal
```

An install can remove it with `{ manifests: { "my-provider": { domainsAudience: null } } }`.

### Audit events

Each successful MCP tool call emits the `mcp.tool_call.completed` audit event.
Sentry keeps audit events in production. The event records the accountable
person, the Thread, the run Source, the tool, and the account that made
the call: `service_account` or `actor`. It does not record the tool arguments.
The Thread history keeps them.

## Runtime dependencies

If a skill needs a CLI or system package inside the sandbox, declare that in `plugin.yaml`:

```yaml title="plugin.yaml"
runtime-dependencies:
  - type: npm
    package: my-provider-cli
    version: 1.2.3

runtime-postinstall:
  - cmd: my-provider-cli
    args: ["install-assets"]
```

Junior merges runtime dependency declarations from all loaded plugins and prepares them with `junior snapshot create`.
Identical declarations are deduplicated. Plugins that declare different versions of the same npm package cannot share a snapshot, so snapshot creation fails until their versions agree.

## Register the package

Install the plugin next to `@sentry/junior`, then add the package name to a
runtime-safe plugin set:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior/plugins";

export const plugins = defineJuniorPlugins(["@acme/junior-my-provider"]);
```

Point `juniorNitro({ plugins: "./plugins" })` at that module and let
`createApp()` read the enabled set from Nitro's virtual module.

## Add runtime hooks

Most plugins should stay manifest-only. Use a JavaScript plugin definition only
when the plugin must force deterministic behavior at a Junior-owned boundary,
such as installing sandbox helper files or mutating tool input/env before
execution. Hooks are backend code and must be registered explicitly from
app code; Junior never loads them from `plugin.yaml`.

Hook contexts include `ctx.plugin` and `ctx.log`. Use `ctx.log` for
plugin-scoped structured logs instead of writing directly to stdout.

Export one factory from the plugin package. Name it after the plugin domain
followed by `Plugin`, such as `myProviderPlugin`. The factory must remain
callable even when it accepts no options:

```ts title="index.ts"
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";

export function myProviderPlugin() {
  return defineJuniorPlugin({
    manifest: {
      name: "my-provider",
      description: "My provider integration",
      configKeys: ["org"],
    },
    hooks: {
      async sandboxPrepare(ctx) {
        ctx.log.info("Preparing my-provider sandbox helpers");
        await ctx.sandbox.writeFile({
          path: `${ctx.sandbox.juniorRoot}/my-provider-ready`,
          content: "ok\n",
        });
      },
      commandEnv(ctx) {
        ctx.env.set("MY_PROVIDER_NON_SECRET_FLAG", "1");
      },
    },
  });
}
```

Do not prefix the public factory with `create` or export a prebuilt registration
under the domain name. A single callable `<domain>Plugin(options?)` export keeps
registration consistent across plugins. Call it as `myProviderPlugin()` when it
has no configuration, or pass options when the package defines them.

Do not ship `plugin.yaml` for the same plugin. The JavaScript definition owns
both the manifest surface and the hooks. If the same package also ships
`skills/`, add `packageName: "@acme/junior-my-provider"` so Nitro copies those
skills into the deployment bundle.

Enable the plugin from the app plugin module:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { myProviderPlugin } from "@acme/junior-my-provider";

export const plugins = defineJuniorPlugins([myProviderPlugin()]);
```

Use `ctx.decision.replaceInput(...)` only with object-shaped tool input. Junior
rejects non-object replacements before the tool runs.

### Runtime hooks

Use the smallest surface that matches the deterministic boundary your plugin needs:

| Surface                  | Purpose                                                                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sandboxPrepare(ctx)`    | Prepare files or runtime state inside a sandbox before agent tools run.                                                                                                                                                        |
| `beforeToolExecute(ctx)` | Deny, redirect, or rewrite object-shaped tool input and set non-secret env values before a tool runs.                                                                                                                          |
| `commandEnv(ctx)`        | Set non-secret env values, such as a git identity, for each command that Junior runs in the sandbox for the Actor: `bash`, and core tool steps such as an artifact's commit. Setup commands do not get them.                  |
| `afterToolExecute(ctx)`  | Check a finished tool call, such as the files it changed. Add guidance to its result or reject the result.                                                                                                                     |
| `beforeMcpTool(ctx)`     | Change the arguments of one hosted MCP call of the plugin's provider just before it runs, such as to add a requester footer. It runs after action review, so add only text that plugin code writes. For a call from the [MCP gateway](/operate/mcp-gateway/), `agentName` is the other agent and there is no `threadLink`. |
| `afterMcpTool(ctx)`      | Run junior-owned side effects after a successful hosted MCP tool call. Prefer this for Thread annotations instead of inventing a parallel tool contract. Junior saves no annotation for a tool with `readOnlyHint: true`. The MCP gateway does not run it. |
| `tools()`                | Return the plugin's tool definitions. They take no Turn context. Tool names must be plugin-local camelCase names.                                                                                                              |
| `disabledTools(ctx)`     | Return a reason for each tool that the current Turn cannot use, keyed by plugin-local tool name.                                                                                                                               |
| `heartbeat(ctx)`         | Run bounded periodic work from Junior's internal heartbeat route.                                                                                                                                                              |
| `apiRoutes(ctx)`         | Return a Hono or fetch-compatible app mounted under `/api/plugins/:pluginName/*` with auth already applied. Use `ctx.users.resolve(email)` only when the route must link work to one person.                                   |
| `findAccount(ctx)`       | Return the provider account of the exact login `ctx.handle`, with the `verifiedEmails` that the provider verified for it in your organization. Junior asks when it meets an account that no person linked. |
| `searchUsers(ctx)`       | Return the provider accounts that match `ctx.query`, such as an exact login. `userLookup` links each account to a known person. A search that fails is logged and left out of the result.                                      |
| `tasks`                  | Register plugin-owned background tasks. A task without `payload` runs after each completed session and loads bounded run context with `ctx.run.load()`. A task with `payload` runs only when `ctx.tasks.start(...)` starts it. |

When a hook, tool, or task belongs to a Thread, Junior records the cost
of each `ctx.model`, `ctx.decider`, `ctx.embedder`, and `ctx.reranker` call.
The Thread cost includes it. Do not put `costUsd` on your own events,
because Junior then counts that cost two times. To show model cost in a plugin
report, read `pluginModelCostEventNames` events with `ctx.eventStats`.

In `beforeToolExecute`, `ctx.decision` can stop a tool call before it runs:

- `ctx.decision.redirect(message, { reason })`: a different path is correct.
  The message tells the agent what to do instead, for example "Use
  `myProvider_clone`." The optional `reason` is a snake_case code, such as
  `clone_in_bash`, that Junior records as `app.tool_error.reason`. Do not put
  input or message text in it.
- `ctx.decision.deny(reason)`: a policy refusal. Junior tells the agent not to
  retry or work around the block, and to explain it.

Both return the message to the agent as the tool result. Neither ends the
turn, and neither is reported to Sentry as an exception.

`afterToolExecute` runs after each tool call that finishes without an error,
including `bash` and Code Mode script calls. Return early for tools that the
check does not cover. `ctx.sandbox` runs commands in the Run's sandbox, and
`ctx.workspace` gives the active Workspace name and its repositories with their
checkout paths. To run a check in some Workspaces only, return early when
`ctx.workspace?.name` is not one of them. Use `ctx.decider.decide(...)` for a fast classifier choice, or
`ctx.model.completeObject(...)` for a judgment that needs reasoning.

- `ctx.decision.nudge(message)`: add guidance after the tool result. The agent
  reads both. The tool output does not change, so JSON output stays valid. In
  a Code Mode script, the script gets the unchanged value, and the guidance
  shows under that call in the `codemode` result.
- `ctx.decision.deny(reason)`: replace the result with a policy refusal. The
  tool already ran, so undo its effects first when they must not stay.

A hook that throws is logged, and the tool result stays unchanged.

`tools()` takes no arguments and returns the same definitions in every Turn.
Junior reads them for the static tool registry with no Turn. Each tool gets the active
Turn context as the third argument of `execute(input, options, ctx)`, with
`ctx.state` and `ctx.log`. Call `ctx.users.resolveActor()` only when a tool needs the active actor's linked
identity or user. Call `ctx.users.resolveTimezone()` when a tool needs the
active actor's IANA timezone. It returns the install default when Junior does
not know the person's timezone. A tool that sends model text to your provider
must call `ctx.users.replaceSlackMentions(input, provider)` first. The model
reads Slack threads, so it can copy Slack syntax such as `<@U123>`. The call
rewrites every string in `input`, outside Markdown code. A Slack user becomes
`@handle` of their linked account at `provider`, or their name. When a tool
input names a person by email, Slack mention, or name, call
`ctx.users.findLinkedHandle(query, provider)`. It returns `found` with the
`handle` of the linked account at `provider`, or `unlinked`, `ambiguous`, or
`not_found`. Return tool definitions keyed by the plugin-local tool
names your plugin owns.
Junior exposes them to the agent as `<pluginNamespace>_<toolName>`, where
`pluginNamespace` is derived from the plugin manifest name. For example,
`my-provider` tool `ping` is exposed as `myProvider_ping`.

```ts title="index.ts"
import {
  defineJuniorPlugin,
  pluginToolOutputSchema,
  zodTool,
} from "@sentry/junior-plugin-api";
import { z } from "zod";

const pingOutputSchema = pluginToolOutputSchema.extend({
  latency_ms: z.number(),
});

export function myProviderPlugin() {
  return defineJuniorPlugin({
    manifest: {
      name: "my-provider",
      description: "My provider integration",
    },
    hooks: {
      tools() {
        return {
          ping: zodTool({
            annotations: {
              readOnlyHint: true,
              openWorldHint: true,
            },
            description: "Check my-provider connectivity.",
            inputSchema: z.object({}),
            outputSchema: pingOutputSchema,
            privateTraceResult: (result) => ({
              latency_ms: result.latency_ms,
            }),
            execute: async (_input, _options, ctx) => {
              ctx.log.info("Running my-provider ping");
              return {
                latency_ms: 12,
              };
            },
          }),
        };
      },
    },
  });
}
```

The output schema describes the tool's successful value directly. Do not wrap
it in generic `ok`, `status`, or `data` fields. Throw `PluginToolInputError` for
model-repairable failures; Junior projects successful values and thrown errors
onto the agent runtime's separate result channels.
Pass `{ reason: "snake_case_code" }` to count a failure in telemetry. The code
must hold no input or message text.

Guardian reviews each call of a plugin tool before it runs. Only a tool
with `readOnlyHint: true` and no `destructiveHint: true` runs without review.
Set `readOnlyHint: true` only when the tool never writes. A plugin cannot
turn review off for its own tools. For remote MCP tools, see
`mcp.guardian.skipReview`.

Annotations describe side effects; they do not authorize an action. Add
`guardian(input, ctx)` to tell Guardian what one call touches:

```ts
async guardian(input, ctx) {
  const target = `${input.repo}#${input.number}`;
  const own = await isOwnPullRequest(input.repo, input.number, ctx);
  return own && onlyTextChanges(input)
    ? { target, audience: "world", decision: "allow", reason: "own-pr-text" }
    : { target, audience: "world" };
},
```

- `target` names what the call touches, such as a pull request or a channel.
- `audience` is `internal` when only people in your organization can read
  the target, and `world` otherwise. Guardian counts an unknown audience as
  `world`.
- `decision` is optional. `deny` and `ask` always hold, and only the
  person's yes to that exact call clears an ask. `allow` removes only
  Guardian's check that somebody asked for this exact step, such as an
  update of the text of Junior's own pull request. Every other check still
  applies, so Guardian still stops private data that goes public.
- `reason` is a short, stable label, such as `own-pr-text`. The decision
  record keeps it.
- `ctx.codeChanges.list(...)` reads Junior's own code records, and
  `ctx.cache` with `ctx.egress` reads the provider as Junior's own account.

A plugin can also set `hooks.guardian`:

- `tools` maps the exact name of a remote MCP tool to the same function, for
  tools that have no definition in plugin code. A name that the plugin also
  defines as a tool is an error, and Junior logs a name that the MCP server
  does not list.
- `context(call, ctx)` returns short fact lines for Guardian: general ones
  when `call` is undefined, and ones about the call otherwise.
  `call.audience` is the audience of the call's target, or undefined when
  nothing says who can read it. Write each line from a template, from plugin
  code and stored records, never from text that outsiders can write, such as
  titles or comments. Lines are facts, never permissions, and they never
  clear a refusal.

Read facts from the input and from stored records only. Never use what a
tool result or the input claims about who can read a target. `guardian` runs
before review, so it must not write anything. Review runs after
`replaceInput`, while values added through `ctx.env` remain execution-only.
Keep action targets and side effects in typed input so Guardian can review
them.

Use `privateTraceResult` only for fields that are safe to retain when the
Thread is private. Without it, Junior records bounded result metadata
instead of the raw structured result.

`tools()` cannot read the Turn, so the tool list stays the same in every Turn.
A change to the tool list invalidates the model provider's prompt cache. When
one Turn cannot use a tool, return a reason for it from `disabledTools(ctx)`.
Junior keeps the tool in the tool list. A call to it fails with the reason
before Junior checks its arguments, reviews it, or runs it.

```ts
disabledTools(ctx) {
  return ctx.source.kind === "parent_message"
    ? { ping: "Child agents cannot ping my-provider." }
    : {};
},
```

Every hook context has `ctx.cache`. Use it to keep short-lived copies of
provider reads, such as a user's role. It is not durable. Junior can drop an
entry at any time, so keep data that must survive in `ctx.state`. Return a
`ttlMs` to cache the value. Omit `ttlMs` to skip the cache for a result, such
as an incomplete response. A load that throws is not cached, and concurrent
callers for one key share one load. Set `staleIfError: true` to keep the value
for a day after its TTL: when a later load throws, such as during a provider
outage, the cache returns that value. Do not set it on an answer about access,
because access must expire with its TTL. When a provider webhook carries a
changed object, write it with `ctx.cache.update(key, next)`. `next` gets the
cached value and returns the new entry, so the next read needs no provider
call. When the webhook says only that the cached value is wrong, such as when
an object moved, drop it with `ctx.cache.delete(key)`, so the next read loads
it. To read the entries of many objects, such as a page of cards, use
`ctx.cache.getMany(keys)`: it reads them all in one round trip.

```ts
const role = await ctx.cache.getOrLoad(`role:${repo}:${login}`, async () => ({
  value: await loadRole(repo, login),
  ttlMs: 10 * 60 * 1000,
}));
```

`heartbeat(ctx)` is for plugins that need server-side background work.
Use `ctx.state` for plugin-namespaced durable state. Use
`ctx.agent.dispatch(...)` when the heartbeat needs Junior to run an autonomous
agent task, and `ctx.agent.get(...)` to reconcile that dispatch later. Use
`ctx.events`, `ctx.annotations`, `ctx.codeChanges`, `ctx.inboxItems`, and
`ctx.threadChanges` as from a plugin route.

A plugin that adds Inbox items with `ctx.inboxItems` registers each subject
kind in `inboxSubjects`. Each kind sets `owner`: a table of the plugin, the
column that holds the subject id, and the column that holds the Thread
id, in snake_case. Each item belongs to the Thread in that row, and
the Destination of that Thread sets who can see the item. Save the row
before you add the item. Add a unique index, so that at most one row with a
Thread has each subject id.

Junior names each item from data that it already has. A `codeChange` kind
uses its code change, a kind with the `annotation` owner uses the title of
the object's card, and any other kind uses its `label`. Set `ask` to show what
the open items of the kind ask, such as `{ label: "Retry" }`. An item stores
no title of its own.

A kind can set `actions`: buttons that each open item of the kind shows, such
as `{ id: "resume", label: "Resume" }`, with an optional `icon` such as
`"wrench"` that the dashboard shows before the label. A click closes the item
as done and calls your `inboxItemAction` hook with the item and the action id.
Do the work there. A retry of the same click calls the hook again, so make it
safe to repeat.

`history(subject)` returns the items of a subject, newest first. Each closed
item says when and how it closed, and the action that closed it. Read what
people did, such as a dismiss or an action, from it. Do not copy it into a
table of your plugin.

```ts
inboxSubjects: [
  {
    kind: "deploy_stopped",
    label: "Deploy stopped",
    actions: [{ id: "retry", label: "Retry" }],
    owner: {
      table: "my_provider_deploys",
      subjectId: "deploy_id",
      threadId: "conversation_id",
    },
  },
],
```

A plugin that records code changes with `ctx.codeChanges` also sets
`codeLinks` in its registration. Junior does not store links. It calls
`codeLinks.change({ repository, number })` and `codeLinks.repository(name)` to
link each code change and repository.

Use `ctx.threadChanges.apply(...)` when readers must see Inbox item
changes together, such as the close of every ask of a merged pull request.
Junior saves the batch in one write. When one entry fails, Junior saves no
entry. A batch has at most 100 entries. A change at the provider changes no
annotation: cards read the object live.

```ts
await ctx.threadChanges.apply({
  inboxItems: [
    { threadId, close: { subject, reason, status: "done" } },
  ],
});
```

```ts title="index.ts"
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";

export function myProviderPlugin() {
  return defineJuniorPlugin({
    manifest: {
      name: "my-provider",
      description: "My provider integration",
    },
    hooks: {
      async heartbeat(ctx) {
        const lastDispatch = await ctx.state.get<{ id: string }>(
          "last-dispatch",
        );
        if (lastDispatch) {
          const dispatch = await ctx.agent.get(lastDispatch.id);
          ctx.log.info("Checked background dispatch", {
            status: dispatch?.status ?? "missing",
          });
        }

        return { dispatchCount: 0 };
      },
    },
  });
}
```

Heartbeat dispatches are durable, signed, bounded, and scoped to the plugin
that created them. Plugins can dispatch only to validated Slack destinations
and receive projection records, not raw runtime state. Pass `title` to name
the dispatch Thread. When you omit it, Junior generates one from
`input`.

### Retry a failed write with a task

A provider can send a webhook only once. When a write in your route fails,
start a task with `ctx.tasks.start(...)` and return success. Junior sends the
task on its plugin task queue, then runs it in the background. When the send
fails, `ctx.tasks.start` throws. Heartbeats can also start tasks.

Register the task in `tasks` with a Zod `payload` schema. Junior sends the
payload as JSON in the queue message and parses it with the schema before
each run. When a run throws, the queue runs the task again after 30, 60, 120,
and then 240 seconds. After the fifth run fails, Junior logs
`plugin.task.failed` and stops.

Junior turns the plugin, task name, and `key` into a hash and uses it as the
queue idempotency key, so a key can be longer than the queue allows. A second
start with the same key does nothing while the queue keeps the first
message. Use a key that names one change, such as the pull request id and its
update time. A run can happen more than once, so make the write safe to
repeat.

```ts title="index.ts"
const statusPayload = z.object({ id: z.string(), status: z.string() });

defineJuniorPlugin({
  manifest,
  tasks: {
    applyStatus: {
      payload: statusPayload,
      async run(ctx: PluginStartedTaskContext<z.output<typeof statusPayload>>) {
        await saveStatus(ctx.db, ctx.payload);
      },
    },
  },
  hooks: {
    routes(ctx) {
      return [
        {
          method: "POST",
          path: "/api/webhooks/my-provider",
          async handler(request) {
            const change = statusPayload.parse(await request.json());
            try {
              await saveStatus(ctx.db, change);
            } catch {
              await ctx.tasks.start({
                key: `status:${change.id}:${change.status}`,
                name: "applyStatus",
                payload: change,
              });
            }
            return new Response("Accepted", { status: 202 });
          },
        },
      ];
    },
  },
});
```

The task context has `ctx.payload`, `ctx.state`, `ctx.annotations`,
`ctx.codeChanges`, `ctx.threadChanges`, and `ctx.events`, as in a
plugin route. Use `ctx.events.publish(...)` to publish an Event that the task
finds.

### Wait for a provider with a task

Some providers compute a value a short time after their webhook. To read it
later, start the task with `delaySeconds`. The queue holds the first run for
that many seconds. While the value is not ready, throw, and the queue runs the
task again with the backoff above.

`ctx.lastDelivery` is true on the last run. When that run throws, the queue
does not run the task again. On that run, write a fallback instead of
throwing, such as a short cache entry that makes the next read ask the
provider.

```ts title="index.ts"
async run(ctx: PluginStartedTaskContext<z.output<typeof statusPayload>>) {
  const status = await readComputedStatus(ctx.payload.id);
  if (status) return await saveStatus(ctx.db, status);
  if (!ctx.lastDelivery) throw new StatusNotReadyError(ctx.payload.id);
  await markStatusUnknown(ctx.db, ctx.payload.id);
}
```

A key that names the event's time window makes events in one window share a
run, while later events start their own run, with their own retries.

## Add a link type

A link type turns a URL in a reply or message into an object card in the
dashboard. It works like an Android `<intent-filter>`. You declare static
filters, and Junior matches each URL against them without your code. Then
Junior calls `canView` of the most specific match, and calls its `resolve`
only when `canView` returns true.

```ts title="index.ts"
defineJuniorPlugin({
  manifest: { name: "my-provider", description: "My provider integration" },
  objectLinks: [
    {
      objectTypes: ["task"],
      filters: [{ host: "tracker.example.com", pathPattern: "/issues/*" }],
      async canView(ctx, url) {
        return await viewerCanOpenIssue(ctx.viewer, url);
      },
      async resolve(ctx, url) {
        const issue = await readIssue(ctx, url);
        if (!issue) return undefined;
        return {
          kind: "object",
          key: `issue:${issue.id}`,
          objectType: "task",
          label: issue.key,
          title: issue.title,
          url: issue.url,
          status: issue.status,
          facts: { type: "task", assignees: issue.assignees },
        };
      },
    },
  ],
});
```

- **Filter.** `scheme` is `https` when you omit it. `host` is an exact host
  or `*.example.com`. Give one of `path` (exact), `pathPattern` (a `*`
  segment matches one segment), or `pathPrefix`. For a redirect page, such
  as a sign-in page, `target: { param, filters }` claims the URL only when
  that query parameter holds a URL that `filters` claim. Junior picks an exact host
  before a wildcard host, and an exact path before a pattern before a
  prefix. Two link types with equal filters for the same URLs stop app
  startup. An `https` URL that no link type claims gets a `web_page` card from core,
  from its oEmbed provider or its Open Graph tags. Your filter always wins
  over it.
- **Access.** `canView` is required. Return true only when `ctx.viewer` can
  open the object, and false when you cannot tell. For a public object,
  return true. `ctx.egress` calls your provider as a system Actor. It gets
  only credentials that your plugin owns, never the viewer's, so `canView`
  must check the viewer, not only that the call works.
  `ctx.viewerEgress` uses only the viewer's own stored OAuth token for your
  provider. It never asks the viewer to connect. A viewer without a token
  gets HTTP 401. Use it in `canView` to ask the provider whether the viewer
  can open the object. Junior calls `canView` before each card read and
  again on each Attach.
  For an MCP plugin, `ctx.viewerMcp` calls a provider tool with only the
  viewer's own stored MCP login. List each tool that it may call in
  `mcp.viewer-tools` (`viewerTools` in TypeScript). Without the list, it
  can call no tool. Each tool must be in `mcp.allowed-tools` or
  `mcp.wrapped-tools` when the plugin sets `allowed-tools`. The provider
  must mark the tool read-only.
- **Resolver.** Return the card, or `undefined` for a missing object.
  Junior does not save it on a Thread. Junior's HTTP cache keeps the
  GET responses of `ctx.egress` and `ctx.viewerEgress`, with separate
  entries for each credential. An entry serves for one minute. After that,
  Junior asks your provider with the entry's `ETag` or `Last-Modified`, and
  a `304` keeps the entry. When a read fails, the card shows the last
  entry and when Junior fetched it. Set `httpCache: { ttlMs }` to change
  the minute. When your webhooks keep your own `ctx.cache` entry current,
  set `httpCache: { staleIfError: false, ttlMs: 0 }`, so a change shows at
  once. When `resolve` reads your provider another way, such as through
  `ctx.viewerMcp`, set `cacheCards: true`. Junior then keeps the card for
  one minute for each viewer and URL.
  When a webhook changes an object, call
  `ctx.annotations.objectChanged(subject)` with the object's subject. An
  open page that shows the object then reads its card again. Call it only
  when the object changed, such as when your cache entry changed.
- **Annotations.** When a tool creates or changes an object, return it in
  `objectAnnotations` of the tool result, with `action`, `kind: "object"`,
  `key`, `subject`, `objectType`, `title`, and `url`. Junior saves only
  these fields. Each card reads the object live through your link type.
  Add `label(url)` to the link type to give the short label, such as
  `owner/repo#12`. The label shows when the card cannot load.
- **Subject ids.** When the viewer's own read names the stable id of an
  object that older Annotations name by another id, call
  `ctx.replaceSubjectId({ kind, from, to })`. Junior moves the Annotations
  of your subject kind `kind` from `from` to `to`, and changes nothing else.
  When `from` is unique only in one workspace, set `urlPrefix` to the
  workspace's address: only Annotations whose url starts with it move.
- **Cache-only reads.** The dashboard's page loads and polls, such as the
  Thread feed and the Inbox, make no provider call. They read each
  card with `ctx.cacheOnly` set, and `egress`, `viewerEgress`, and
  `viewerMcp` throw. A card that scrolls into view or is hovered still
  reads live. Set `cacheOnlyReads: true` when your `canView` and `resolve`
  then read only `ctx.cache`, such as objects that your webhooks keep.
  Anyone who can read the Thread or Inbox item sees that stored
  card, so these reads need no viewer access check. Return nothing on a
  miss. Without `cacheOnlyReads`, these reads show only a card that
  `cacheCards` kept, or the saved title and link.
- **Prefetch.** To load many links in one provider call, add
  `prefetch(ctx, urls)`. Junior calls it once per read of many links with
  every URL that the link type claims, before `canView` and `resolve` run
  for each URL. Write the objects to `ctx.cache`, and never return object
  data. A cache-only read calls it only for a link type with
  `cacheOnlyReads`, with `ctx.cacheOnly` set. Then read every cache entry
  that the cards need with one `ctx.cache.getMany`, and return nothing. The
  card reads of the page use what it read. To tell one URL's card read
  what happened, return a `Map` from `url.href` to an outcome.
  `out_of_time` means the read's time ran out before the object loaded.
  That URL's `canView` and `resolve` in the same read get it as
  `ctx.prefetchOutcome`, so they can show only what the cache holds. Other
  reads, such as an Attach, get no outcome, so they ask the provider as
  usual.
- **People.** For a profile link of a provider account, return
  `await ctx.findPerson({ provider, handle })` when it finds a card. That is
  the Junior person card of the one known person who linked that account.
- **Object types.** `objectTypes` lists each type that `resolve` can
  return. Most link types return one. List more when one URL can open
  different objects, such as a GitHub issue URL that opens a pull request.
  Junior rejects a card of a type that is not in the list.
- **Facts and icon.** Return the facts of the card's `objectType`. Each object type has
  its label, icon, and tones in `@sentry/junior-plugin-api`. To add an object
  type, add it to `objectTypeSchema`, its facts to `object-facts.ts`, and an
  icon to `scripts/generate-object-icons.mjs`.
- **Test.** Test `canView` and the resolver for a viewer that can read the
  object, and for a viewer that cannot.

To start work for one person, such as the author of a webhook event or the
sender of an email, use `ctx.agent.dispatchForIdentity(...)` from a heartbeat
or a webhook route. Name the person with one of these:

- `subjectId`: the provider account id that the OAuth account-linking flow
  stored.
- `verifiedEmail`: an address that your plugin proved the person sent from.
  Never use an address that only appears in content.

Junior starts work only when the person is a current member of the Slack
workspace, with a Slack email on the allowed domains. When their Slack account
is deactivated, they lose this trust. `input` becomes their first message in a new
public Thread in the dashboard, as if they sent it there. The Thread
is not in Slack. For any other person, Junior returns
`{ status: "not_linked" }` and calls no model.

```ts
const result = await ctx.agent.dispatchForIdentity({
  idempotencyKey: `event:${event.id}`,
  input: "Look at the issue that this person opened.",
  subjectId: event.sender.id,
});
```

When a person or bot wrote an Event, such as a comment, set `author` on it.
Your plugin reports facts, and Junior decides trust:

- `handle`: the provider login, for labels only.
- `subjectId`: the provider account id, only when the provider authenticated
  that account as the author.
- `bot`: the author is a bot account.
- `trusted`: your plugin config lists the author, such as a review bot.
- `text`: the author's own words, without quoted text. Leave these words out
  of `untrustedText`, which keeps only the rest, such as the quotes. Junior
  shows each part once.

Junior trusts the author with the same check as `dispatchForIdentity`, or when
`trusted` is set. In a watch, the `text` of a trusted person is their request.
The text of a bot, and all text in an event automation, is context for the job.
For any other author, Junior says that it could not verify the account. Leave
`author` out when no person wrote the Event, such as a check result.

People do not have to link their account when your plugin has a `findAccount`
hook. When Junior meets an account that no person linked, it asks the hook for
the emails that the provider verified, and links the account to the current
Slack member with one of these emails on the allowed domains. Junior does this
for an Event author and for the logins that you give to
`ctx.users.findIdentityIds`. Never return an email that a person can set
without proof, such as a commit email.

Set `feedback: true` in the declaration of each event type that carries a
person's feedback, such as a comment or a review. Junior then drops the Event
when its author is missing or not trusted. `ctx.events.publish(event)` returns
`{ startedWork }`. When your plugin shows that it saw the feedback, such as
with a reaction, do it only after `startedWork` is `true`.

When an Event is about an item that somebody opened, such as a new issue, set
`openedBy` to that account, in the same shape as `author`. When Junior cannot
trust it, an event automation runs without its creator's credentials, and the
Work owner has `fromOutside: true`. Your plugin must then refuse to write to
that person.

## Validate

Run validation before deploy:

```bash
pnpm exec junior check
```

`junior check` validates manifest and skill structure. The deploy build runs
`junior snapshot create`, which installs your runtime dependencies. Confirm that
its build log lists them.

## Next step

Use [Plugins](/extend/) for packaged plugin registration, then verify auth behavior with [Plugin Auth & Context](/reference/runtime-commands/).
