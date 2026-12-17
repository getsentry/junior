---
title: Hex Plugin
description: Configure the hosted Hex MCP server for data warehouse query workflows.
type: tutorial
prerequisites:
  - /extend/
related:
  - /concepts/security-and-authority/credentials-and-oauth/
  - /operate/security-hardening/
---

The Hex plugin uses Hex's hosted MCP server so Slack users can run analytical queries against the data warehouse from Junior.

Junior exposes only Hex's read tools: `search_projects`, `get_me`, `get_project`, `list_cells`, `get_cell`, `get_cell_image`, `get_cell_output`, `get_run`, and `list_data_connections`. Hex's tools that create, edit, or run projects are not exposed, because their edits change live project drafts.

Threads run through the plugin's `hex_runQuery` tool. It starts a thread, or asks a follow-up in one, and waits for Hex's agent to answer. `hex_getThread` reads an existing thread, such as one that a person shares, without asking Hex's agent anything. Hex cannot continue a thread that was started in the Hex app.

Hex checks each user's workspace role and project permissions on every call. Threads and project search need the Explorer role or higher. The project tools need the Editor role or higher. See [Hex MCP Server](https://learn.hex.tech/docs/api-integrations/mcp-server).

Requires a Hex Team or Enterprise plan.

## Install

Install the plugin package alongside `@sentry/junior`:

```bash
pnpm add @sentry/junior @sentry/junior-hex
```

## Runtime setup

Add `hexPlugin()` to the plugin set exported from `plugins.ts`:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { hexPlugin } from "@sentry/junior-hex";

export const plugins = defineJuniorPlugins([hexPlugin()]);
```

## Auth model

- No `HEX_API_TOKEN` or shared secret is required.
- Each user completes OAuth the first time Junior calls a Hex MCP tool on their behalf.
- Junior sends the authorization link privately, then resumes the same thread automatically after the user authorizes.

## Config

### Environment variables

<details class="plugin-config">
<summary><code>HEX_MCP_URL</code></summary>

MCP endpoint for the Hex deployment this Junior instance uses.

- **Define:** Set `HEX_MCP_URL` in the deployment environment, then redeploy
- **Default:** `https://app.hex.tech/mcp`
- **Required:** No
- **Environment override:** `HEX_MCP_URL`

Common values are `https://eu.hex.tech/mcp` for EU, `https://hc.hex.tech/mcp` for HIPAA, and `https://your-company.hex.tech/mcp` for single-tenant deployments.

</details>

## Skills

The plugin ships one skill:

- **hex** — Asks Hex's agent data questions, reads existing threads, and reads Hex projects.

## What users can do

- Query data from the Hex data warehouse using natural language or raw SQL.
- Read a Hex thread that someone shares.
- Find Hex projects and read their cells and charts.

## Verify

Confirm a real user can connect and query successfully:

1. Ask Junior to check usage data for a known Sentry customer.
2. Complete the private OAuth flow when Junior prompts for it.
3. Confirm the thread resumes automatically and includes Hex query results.
4. Open Junior App Home and confirm Hex appears under `Connected accounts`.

## Failure modes

- No auth prompt or no resume: the user still needs to complete the OAuth flow. Retry the request and finish the private authorization flow when prompted.
- Query timeout: Hex threads can take time to process. `hex_runQuery` checks the thread up to 10 times, about 20 seconds apart. Complex queries may need to be simplified.
- No data returned: verify the entity identifier in the prompt matches what's in the warehouse. Narrow the query and try again.
- Wrong Hex workspace: verify `HEX_MCP_URL` points to the correct deployment if your org uses a custom Hex domain.

## Next step

Review [Credentials & OAuth](/concepts/security-and-authority/credentials-and-oauth/) and [Security Hardening](/operate/security-hardening/).
