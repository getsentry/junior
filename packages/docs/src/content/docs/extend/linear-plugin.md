---
title: Linear Plugin
description: Configure Linear issue workflows and issue events.
type: tutorial
summary: Connect Linear for issue work, then optionally enable webhooks for issue event automations.
prerequisites:
  - /extend/
related:
  - /concepts/security-and-authority/credentials-and-oauth/
  - /concepts/watches/
  - /operate/security-hardening/
---

Use the Linear plugin to find, create, update, comment on, and triage Linear issues from Slack. Each user connects their own Linear account through Linear's hosted MCP server.

Optional webhooks let Junior publish `issue.created` and `issue.assigned` events for subscriptions and event automations. User MCP OAuth and webhook ingress stay separate.

## Install

```bash
pnpm add @sentry/junior @sentry/junior-linear
```

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { linearPlugin } from "@sentry/junior-linear";

export const plugins = defineJuniorPlugins([linearPlugin()]);
```

Register `linearPlugin()` so Junior loads the webhook route.

## Auth model

- No `LINEAR_API_KEY`, shared workspace token, or custom OAuth app is required for the default setup.
- An admin can also connect an optional [service account](#optional-service-account) for people who have not connected Linear.
- Each user completes Linear's MCP OAuth flow the first time Junior calls a Linear MCP tool on their behalf.
- Junior sends the authorization link privately, then resumes the same thread automatically after the user authorizes.
- Webhooks use a separate Linear webhook secret. They do not use the user's MCP OAuth grant.

Junior uses Linear's hosted MCP tools for reads and writes. When an issue is created through that path, Junior links it to the current Thread.

Each issue and comment that Junior creates ends with a `via` line. It names the person or automation that asked for it, and links to the Junior session when the dashboard is enabled. Edits keep the text that the issue or comment already has.

## Optional service account

A Junior admin can connect one Linear account that Junior itself uses, for
example `junior@example.com`. Then people who have not connected Linear can
find and read issues, create and update issues, and add comments without
OAuth. Scheduled automations can do the same.

1. Create the Linear account and add it to your workspace. Give it only the
   teams that everyone who can talk to Junior may read and write.
2. In the Junior dashboard, open **Admin**. Under **Service accounts**, click
   **Connect** on Linear. Only Junior admins see this section.
3. Sign in to Linear as that account, not as yourself.
4. Return to the Admin page. Linear shows as connected, with the admin who
   connected it.

If the dashboard is not available, run `junior service-account connect linear`
on a machine with a browser and the deployment `REDIS_URL`.

The service account can use each tool that Linear marks read-only. It can
also use the issue and comment writes: `save_issue`, `save_comment`,
`CreateIssue`, `UpdateIssue`, and `PostComment`. Linear's MCP server serves an
older and a newer set of tool names, and Junior supports both. For any other write, such as
projects, documents, or deletes, Junior asks the person to connect their own
Linear account. After they connect, Junior uses their account for all Linear
tools. Issues and comments that the service account saves show that account as
their author.

To remove the account, click **Disconnect** on the Admin page, or run
`junior service-account disconnect linear`. If Linear revokes the grant,
Junior removes the account and falls back to per-user OAuth.

### Use only the service account

To stop people from connecting their own Linear accounts, turn off user OAuth
in your plugin list. Then everyone uses the shared account, and Junior never
sends a Linear connect link. Junior hides the Linear tools that the service
account does not list, so only reads and issue and comment saves stay
available:

```ts title="plugins.ts"
export const plugins = defineJuniorPlugins([linearPlugin()], {
  manifests: {
    linear: { accounts: { userOAuth: false } },
  },
});
```

Until an admin connects the account, Junior tells people that Linear is not
available yet.

## Public teams

Linear can sync issues to GitHub repositories. When some of those repositories
are public, list the keys of the teams that sync, so that action review keeps
private detail out of their issues:

```ts title="plugins.ts"
export const plugins = defineJuniorPlugins([
  linearPlugin({ publicTeams: ["SDK", "DOCS"] }),
]);
```

Action review reads the team of each issue or comment write from its input.
The input can give a team key, a team name, an issue identifier such as
`SDK-12`, or the UUID of an issue or team. For a name or a UUID, Junior uses
the team that a Linear result showed for it: in the last 30 days for a team,
and in the last 30 minutes for an issue. A write to a listed team counts as
public. A write to another team counts as internal. A write whose team Junior
cannot find counts as public, unless you list no public teams.

A new comment thread always counts as internal, because Linear syncs only the
replies in its synced thread. Everything else in Linear, such as a project, a
document, or a customer request, counts as internal too.

## Config

Ask Junior to set Thread config in a Slack channel or Space, or define the same keys for every Thread with `createApp({ configDefaults })`. Set deployment variables in the Junior environment, then redeploy. Explicit values in a request always win over Thread defaults.

### Thread defaults

<details class="plugin-config">
<summary><code>linear.team</code></summary>

Default owning team for issue creation when a request does not name one.

- **Define:** ask Junior to set `linear.team`
- **Install-wide default:** `configDefaults["linear.team"]`
- **Required:** No
- **Environment override:** None

</details>

<details class="plugin-config">
<summary><code>linear.project</code></summary>

Default project for issue creation when a request does not name one. Use it only when the Thread is genuinely centered on one project.

- **Define:** ask Junior to set `linear.project`
- **Install-wide default:** `configDefaults["linear.project"]`
- **Required:** No
- **Environment override:** None

</details>

### Environment variables

<details class="plugin-config">
<summary><code>LINEAR_WEBHOOK_SECRET</code></summary>

Webhook signing secret used to verify Linear issue webhooks.

- **Define:** Set `LINEAR_WEBHOOK_SECRET` in the deployment environment
- **Required:** Yes for events; otherwise no
- **Environment override:** `LINEAR_WEBHOOK_SECRET`

</details>

## What users can do

- Look up Linear issues, teams, projects, and related workflow state.
- Create a new Linear issue from Slack thread context.
- Update issue fields such as state, assignee, title, or description.
- Add comments that preserve relevant code, Sentry, or reproduction links already present in the Thread.
- Create temporary watches or durable event automations for new and newly assigned Linear issues when webhooks are enabled.

## Set up issue webhooks

Create a Linear webhook in API settings for the workspace or team that should send issue events.

1. Open Linear **Settings → API → Webhooks**.
2. Create a webhook for the `Issue` resource.
3. Set the webhook URL to:

```text
https://<junior-host>/api/webhooks/linear
```

4. Copy the webhook signing secret into `LINEAR_WEBHOOK_SECRET`.
5. Redeploy Junior.

Junior verifies the `Linear-Signature` header on every delivery. Events stay disabled until `LINEAR_WEBHOOK_SECRET` is set.

Only workspace admins, or OAuth applications with the `admin` scope, can create or read Linear webhooks.

## Watches

Set `LINEAR_WEBHOOK_SECRET` to enable watches. See [Watches](/concepts/watches/) for the difference between temporary watches and durable event automations.

### `issue`

Subscribe to one issue with its Linear identifier, such as `SRE-123`.

<details class="event">
<summary><code>issue.created</code></summary>

The issue was created.

</details>

<details class="event">
<summary><code>issue.assigned</code></summary>

The issue got a new assignee, or was created with one.

</details>

### `team`

Subscribe to issues in a team with the Linear team key, such as `SRE`.

<details class="event">
<summary><code>issue.created</code></summary>

An issue was created in the team.

</details>

<details class="event">
<summary><code>issue.assigned</code></summary>

An issue in the team got a new assignee, or was created with one.

</details>

Create the watch or event automation before the issue arrives. Junior does not replay earlier webhooks.

Identifiers are normalized to uppercase. Prefer team-scoped event automations for monitor workflows that create many new issues.

An event automation selects a team or an issue with filters instead of an
identifier. Each event needs a `team_key` or an
`issue_identifier` filter, because an issue carries its title and description
and a team can be private. Junior saves both in uppercase. The filter does not
check that the creator can see the team. See
[Automations](/concepts/automations/).

Optional `match` values come from the resource type. For Linear issue and team events, `team_key` is the uppercase team key such as `SRE`. Junior drops events that do not match before it wakes the agent. For “all new issues in SRE”, a watch uses the team identifier and an event automation uses `match.team_key`.

To start work when someone assigns an issue to Junior, use `issue.assigned`
with `team_key` and `assignee_id`. `assignee_id` is the Linear user ID of the
[service account](#optional-service-account), not its name.

## Verify

**OAuth:** Ask Junior to create or update a real Linear issue, complete the private authorization flow, and confirm the issue key or URL returns in the same thread.

**Webhooks:** Create an event automation for a team key, then create a test issue in that team. You can also create an issue-scoped event automation with `match.team_key` set to the same team key and confirm non-matching teams do not fire.

## Security

- Junior stores user MCP grants and does not include them in model input.
- Webhooks use the Linear webhook signing secret, not user MCP OAuth.
- Issue title, description, and other payload text are untrusted event content.

## Failure modes

- **No auth prompt or no resume:** Retry the Linear request and complete the private authorization flow when prompted.
- **Wrong team or project target:** Include the team name, project name, or existing Linear issue key explicitly in the Slack request.
- **Duplicate or low-signal tickets:** Give Junior the core problem, impact, and any supporting URLs from the thread so it can create a grounded issue instead of a vague summary.
- **Permission failures after connect:** The user's Linear account may not have access to that team, project, or issue. Retry with a resource the user can access.
- **Webhooks are ignored:** Check `LINEAR_WEBHOOK_SECRET`, confirm the webhook points at `/api/webhooks/linear`, and confirm a matching watch or event automation exists.
- **Event automation stays unavailable:** Events stay disabled until `LINEAR_WEBHOOK_SECRET` is set and Junior is redeployed.

## Next step

Review [Watches](/concepts/watches/) and [Security Hardening](/operate/security-hardening/).
