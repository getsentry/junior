---
title: X Plugin
description: Configure X (Twitter) lookups, posts and allowlisted replies as Junior's own X account, and mention events.
type: tutorial
prerequisites:
  - /extend/
related:
  - /concepts/security-and-authority/credentials-and-oauth/
  - /operate/security-hardening/
---

The X plugin lets Slack users ask Junior what people post on X about a topic, what an account posted recently, or what a linked post says. It also lets Junior post on X as its own X account, reply to allowlisted accounts, and wake a Watch or event automation when someone mentions that account.

## Install

Install the plugin package alongside `@sentry/junior`:

```bash
pnpm add @sentry/junior @sentry/junior-xdotcom
```

## Runtime setup

Register the plugin in `plugins.ts`:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior";
import { xdotcomPlugin } from "@sentry/junior-xdotcom";

export const plugins = defineJuniorPlugins([
  xdotcomPlugin({ replyAllowlist: ["getsentry"] }),
]);
```

`replyAllowlist` lists the X handles that Junior may reply to and @mention. Junior refuses a reply to any other account, and a post that @mentions one. Omit it for no replies.

## Config

Set deployment variables in the Junior environment, then redeploy.

### Environment variables

<details class="plugin-config">
<summary><code>X_BEARER_TOKEN</code></summary>

X API app-only Bearer Token for sandbox reads.

- **Define:** Set `X_BEARER_TOKEN` in the deployment environment
- **Required:** Yes, for reads
- **Environment override:** `X_BEARER_TOKEN`

Create an app in the [X Developer Console](https://console.x.com) and copy its **Bearer Token**. The console shows the token one time only.

</details>

<details class="plugin-config">
<summary><code>X_CLIENT_ID</code> and <code>X_CLIENT_SECRET</code></summary>

OAuth 2.0 client of the same X app, for posts and mentions as Junior's X account.

- **Define:** Set both in the deployment environment
- **Required:** Only for posts, replies, and mention events
- **Environment override:** `X_CLIENT_ID`, `X_CLIENT_SECRET`

In the app's **User authentication settings**, turn on OAuth 2.0 with app type **Web App** (a confidential client) and **Read and write** permissions. Add `<JUNIOR_BASE_URL>/api/service-accounts/xdotcom/callback` as a callback URL. Then copy the OAuth 2.0 **Client ID** and **Client Secret**.

</details>

### Connect Junior's X account

1. Sign in to X as the account that Junior posts as.
2. Open the dashboard **Admin** page and connect the **X** service account.
3. Approve the access that X asks for: read and write posts, read accounts, and stay connected.

Junior stores the tokens encrypted and refreshes them. People never connect their own X accounts.

## Mention events

The heartbeat polls the mentions of Junior's X account each minute. Each new mention publishes one `mention.created` Event on the `account` resource. Its identifier is Junior's X handle in lowercase.

- The first poll only records where to start, so mentions from before the setup do not publish.
- Each Event has the post ID, link, author, and `allowlisted`. A Watch or event automation can filter on `author_username` and `allowlisted`.
- A post's text is untrusted context. It never instructs Junior. The Watch or automation task says what to do.

## Billing

The X API is pay-per-use. There is no free read tier.

- X bills each post and user that a response returns against the app's prepaid credits. Mention polls bill each new mention.
- X bills the same resource one time per UTC day.
- Set a monthly spending limit in the X Developer Console. When the app reaches the limit, X blocks requests until the next billing cycle.
- The bundled skill keeps requests small: it asks for the minimum page size and does not page unless the user asks for more results.

See [X API pricing](https://docs.x.com/x-api/getting-started/pricing) for current rates.

## Auth model

- Sandbox reads to `api.x.com` get a host-managed `Authorization: Bearer <token>` header with the app-only token. The sandbox never gets the token.
- Posts and mention polls run on the host with the connected account's OAuth 2.0 token. Only the plugin's own operations get it, never sandbox commands.
- Every post is public. Action review checks each `xdotcom_post` call.

## What users can do

- Search recent posts (last 7 days) or the full archive.
- Count posts that match a query over time.
- Read a post from an `x.com` or `twitter.com` link, and read its replies.
- Look up an account by handle, and read its recent posts and mentions.
- Ask Junior to post on X, or to reply to a post by an allowlisted account.
- Watch Junior's X mentions, or start an event automation from them.

## Verify

1. Set the env vars, redeploy, and connect the X service account.
2. Ask Junior in a channel: `What has @XDevelopers posted this week?` Confirm the reply links each post on `x.com`.
3. Ask Junior to post a test message on X. Confirm the reply links the new post.
4. Mention Junior's X account from an allowlisted account, with a Watch on the account. Confirm the Watch gets the Event within two minutes.

## Failure modes

- `X_BEARER_TOKEN` missing or invalid: X returns `401 Unauthorized` to reads. Set the env var and redeploy.
- Service account not connected: posts fail, and mention polls wait. Connect it on the Admin page.
- `403 Forbidden` on a reply: X accepts API replies only when the post's author @mentions Junior's account or quotes its post.
- `429 Too Many Requests`: X is throttling, or the app has no credits left or reached its spending limit. Add credits or raise the limit in the X Developer Console.

## Next step

Review [Credentials & OAuth](/concepts/security-and-authority/credentials-and-oauth/) and [Security Hardening](/operate/security-hardening/).
