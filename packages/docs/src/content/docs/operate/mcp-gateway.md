---
title: MCP Gateway
description: Use the MCP tools, connected accounts, and skills of your Junior plugins in Claude Code, Codex, and other agents.
type: tutorial
summary: Let another agent, such as Claude Code, use the MCP tools and skills of your Junior plugins with the same accounts.
prerequisites:
  - /operate/dashboard/
related:
  - /operate/mcp-server/
  - /concepts/security-and-authority/credentials-and-oauth/
  - /concepts/skills-and-plugins/
---

The MCP gateway is an MCP server at `/api/mcp-gateway`. It gives another agent, such as Claude Code, the MCP tools and the skills of your Junior plugins. A person signs in to it the same way as to Junior. Junior sends each call to the provider with that person's account or with the service account. The agent never gets a provider token.

A call to the gateway starts no Turn and creates no Thread. To work with Threads, Inbox items, and Automations from another agent, use the [MCP server](/operate/mcp-server/).

## Before you start

- The app must mount the [dashboard](/operate/dashboard/) with Google sign-in required.
- The app must know its public URL. Set `dashboard.baseURL` or `JUNIOR_BASE_URL`. On Vercel, Junior uses the production URL of the project when you do not set one.
- The agent must support OAuth with Client ID Metadata Documents (CIMD). Such an agent publishes a file about itself, and the URL of that file is its client ID.

These agents have a client ID:

| Agent              | Client ID                                             |
| ------------------ | ----------------------------------------------------- |
| Claude Code        | `https://claude.ai/oauth/claude-code-client-metadata` |
| Claude             | `https://claude.ai/oauth/mcp-oauth-client-metadata`   |
| Codex              | `https://chatgpt.com/oauth/codex/client.json`         |
| Visual Studio Code | `https://vscode.dev/oauth/client-metadata.json`       |

## Turn on the gateway

The gateway is off until you list the agents that can use it. Give each agent a name and its client ID:

```ts title="server.ts"
const { app } = await createApp({
  allowedDomains: ["example.com"],
  mcpGateway: {
    agents: {
      "Claude Code": "https://claude.ai/oauth/claude-code-client-metadata",
      Codex: "https://chatgpt.com/oauth/codex/client.json",
    },
  },
  plugins,
});

export default app;
```

The name shows in the footer that a plugin adds to a change, for example "Action taken by Claude Code via Alice Example" on a Linear issue.

When an agent that is not on the list tries to sign in, the browser shows its client ID. Add that ID to allow the agent. When you remove an agent from the list, its next request fails.

A program on a person's computer can send the client ID of another agent. Thus the list does not prove which program connects. The person must always approve the sign-in.

## Connect an agent

In the dashboard, open **Settings** and select **MCP**. The page shows the gateway URL and the commands for Claude Code and Codex.

For Claude Code, add the gateway, start `claude`, and run `/mcp`. Select `junior-tools`, then **Authenticate**:

```bash
claude mcp add --transport http junior-tools https://<your-domain>/api/mcp-gateway
```

For Codex, add the gateway. Codex starts the sign-in at once:

```bash
codex mcp add junior-tools --url https://<your-domain>/api/mcp-gateway
```

The agent opens your browser. Sign in with Google if the dashboard asks you to. Select **Allow** only if you started this connection.

## Connect your accounts

In the dashboard, open **Settings** and select **Identities**. Connect each account that your agent must use. When a call needs an account that you did not connect, the agent gets a link to this page.

When an admin has connected a service account for a plugin, such as [Linear](/extend/linear-plugin/#optional-service-account), the gateway uses it for people who have not connected their own account. The service account can use only the tools that the plugin allows for it.

The gateway cannot use an account that you connected in Slack. Connect it again in **Settings**.

## Give an agent your skills

An agent reads a skill with the `load_skill` tool. The Linear, Notion, Amplitude, Cloudflare, and Octolens plugins have a skill for the gateway. To add your own skill, set `mcp-gateway` in its frontmatter:

```yaml title="app/skills/weekly-report/SKILL.md"
---
name: weekly-report
description: Write the weekly report from Linear and Notion.
metadata:
  mcp-gateway: true
---
```

Add it only to a skill that works without Junior's Sandbox, its Threads, and its own tools. The agent reads the files of the skill as text, and it cannot run its scripts through the gateway.

## Know what does not apply

- [Guardian](/concepts/security-and-authority/guardian/) does not review these calls. Guardian compares an action with what a person asked in a Thread, and here there is no Thread. The permission settings of the agent decide which calls run.
- The gateway has only the tools of MCP servers that plugins connect. It does not have the tools that a plugin defines in code, such as the GitHub tools, or the tools of Junior itself.
- **Settings** connects only the `oauth` account of a plugin that has both an `oauth` block and an MCP server. The MCP tools of such a plugin need a service account here.

## Access and tokens

- An access token lasts 1 hour, and the agent refreshes it. A connection ends 30 days after you allow it.
- A gateway token works only on `/api/mcp-gateway`. A token of the MCP server and a personal token do not work here.
- Each request checks the [allowed domains](/reference/config-and-env/#allowed-domains) and the list of agents again.
- Each successful tool call emits the `mcp.tool_call.completed` audit event. `app.mcp.client_id` shows which agent made it.

## Verify

Ask the agent to use an account that you connected:

```text
Use junior-tools to list my open Linear issues.
```

The agent calls a tool that starts with `linear__`, and shows your issues.

You can also check the gateway without an agent:

```bash
curl -i https://<your-domain>/api/mcp-gateway -X POST
curl https://<your-domain>/.well-known/oauth-protected-resource/api/mcp-gateway
```

The first request returns `401` with a `WWW-Authenticate` header. The second request returns the resource metadata, with `tools` in `scopes_supported`.

## Troubleshooting

| Symptom                                         | Cause and fix                                                                                                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `404` on `/api/mcp-gateway`                     | `mcpGateway` is not set, or the dashboard does not require sign-in. Set the two, and deploy again.                                                                                                                                               |
| "This app is not on the list of allowed agents" | Add the client ID from the page to `mcpGateway.agents`, and deploy again.                                                                                                                                                                        |
| "Linear needs a sign-in"                        | You have not connected the account, or Linear does not accept it anymore. Open **Settings** and select **Identities**. If the account shows as connected, disconnect it. Then connect it, and ask the agent to try again.                        |
| A provider has no tools                         | You have not connected an account of this provider, or the provider did not answer in 10 seconds. Connect the account, then reconnect the MCP server in the agent. For a provider that fails, look for `mcp_gateway.request.failed` in the logs. |
| A new tool of a provider is missing             | The gateway keeps the tools that it listed for you for one day, and reads them again on each call to that provider. Call another tool of the same provider, then reconnect the MCP server in the agent.                                          |
| The agent asks you to connect again             | The connection is 30 days old, or the agent is not on the list anymore. In Claude Code, run `/mcp`. For Codex, run `codex mcp login junior-tools`.                                                                                               |

## Next step

Read [Skills & Plugins](/concepts/skills-and-plugins/) to write a skill that Junior and your other agents share.
