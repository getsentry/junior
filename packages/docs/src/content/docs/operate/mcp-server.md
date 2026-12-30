---
title: MCP Server
description: Connect Claude Code and other MCP clients to Junior at /api/mcp.
type: tutorial
summary: Connect an MCP client to the remote Junior MCP server, sign in with Google, and read and work with your Threads, Inbox items, and Automations.
prerequisites:
  - /operate/dashboard/
related:
  - /concepts/threads/
  - /operate/mcp-gateway/
  - /reference/handler-surface/
  - /operate/security-hardening/
---

Junior has a remote MCP server at `/api/mcp`. An MCP client, such as Claude Code, can use it to read your Junior Threads, Inbox items, and Automations. The client signs in through your Junior dashboard with Google. It can see only the Threads that you started or take part in.

Only the `:write` scopes start agent work. With `conversations:write`, a client can start a Thread and send messages as you. With `automations:write`, it can create an Automation and run one now. No tool answers an Inbox item.

To use the tools of Junior's plugins, such as Linear, in your MCP client, connect it to the [MCP gateway](/operate/mcp-gateway/).

## Before you start

- The app must mount the [dashboard](/operate/dashboard/) with Google sign-in required. When the dashboard is disabled, or `dashboard.authRequired` or `JUNIOR_DASHBOARD_AUTH_REQUIRED` is `false`, Junior does not mount `/api/mcp`.
- The app must know its public URL. Set `dashboard.baseURL` or `JUNIOR_BASE_URL`. On Vercel, Junior uses the production URL of the project when you do not set one. Preview deployments also use the production URL. To connect a client to a preview deployment, set `JUNIOR_BASE_URL` for that deployment.
- Your MCP client must support OAuth with Client ID Metadata Documents (CIMD). Junior does not support Dynamic Client Registration.

## Connect Claude Code

In the dashboard, open **Settings** and select **MCP**. The page shows the server URL, the Claude Code command, and a JSON config for other clients.

Add Junior as an HTTP MCP server:

```bash
claude mcp add --transport http junior https://<your-domain>/api/mcp
```

Start Claude Code, run `/mcp`, select `junior`, and select **Authenticate**. Claude Code opens your browser.

1. Sign in with Google if the dashboard asks you to.
2. Read the consent page. It shows the client name, the host that publishes the client (for example `claude.ai`), and each scope that the client asks for.
3. Select **Allow** only if you started this connection.

The browser returns to Claude Code, and the server shows as connected.

## Verify

Ask Claude Code to list your Junior Threads:

```text
Use the junior MCP server to list my threads.
```

Claude Code calls the `searchThreads` tool. The result shows up to 50 Threads, newest activity first. Each one has its title, status, roll-up status, location, timestamps, and a dashboard link when the dashboard URL is known.

Then ask for one Thread:

```text
Use junior to summarize my latest thread.
```

Claude Code calls `getThread`. It returns the summary and the last assistant reply, not the full transcript.

You can also check discovery without a client:

```bash
curl -i https://<your-domain>/api/mcp -X POST
curl https://<your-domain>/.well-known/oauth-protected-resource/api/mcp
```

The first request returns `401` with a `WWW-Authenticate` header. The second request returns the resource metadata, with every scope in `scopes_supported`.

## Scopes and tools

A client gets only the tools of the scopes that you allow. A client that does not ask for a scope asks for all of them.

| Scope                  | Tools                                                                                                                                                                     | Effect                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversations:read`   | `searchThreads`, `getThread`, `listThreadMessages`, `getCurrentUser`                                                                                                      | Read the Threads that you started or take part in, and your own email and name.                                                                                                                                                                               |
| `conversations:manage` | `archiveThreads`, `updateThread`, `pinThread`, `setThreadAutoArchive`, `joinThread`, `leaveThread`, `markThreadRead`, `stopThread`, `cancelQueuedMessages`, `updateSpace` | Archive a Thread, change its title, Space, or Slack replies, join or leave it, pin it or mark it read for you, set its auto-archive, stop its running Turn, or drop its queued messages. Rename a Space that you are a member of, or change its instructions. |
| `conversations:write`  | `createThread`, `sendMessage`                                                                                                                                             | Start a Thread or send a message as you. Junior starts a Turn for it.                                                                                                                                                                                         |
| `inbox_items:read`     | `searchInboxItems`, `getInboxItem`                                                                                                                                        | Read the Inbox items that you can see.                                                                                                                                                                                                                        |
| `automations:read`     | `searchAutomations`, `getAutomation`, `listAutomationRuns`, `listAutomationVersions`                                                                                      | Read the Automations that you can see, their settings, runs, and versions.                                                                                                                                                                                    |
| `automations:manage`   | `updateAutomation`, `setAutomationLifecycle`, `deleteAutomation`, `activateAutomationVersion`                                                                             | Edit, pause, resume, or delete an Automation that you can see, or restore one of its versions.                                                                                                                                                                |
| `automations:write`    | `createAutomation`, `runAutomationNow`                                                                                                                                    | Create an Automation in a public channel, or run a scheduled Automation now. Each run starts agent work.                                                                                                                                                      |

Junior also accepts `review_items:read`, the old name of `inbox_items:read`, so clients and grants from before the rename keep working.

`getThread` returns metadata, including the summary, the last assistant reply, and the messages that no Turn has read yet. When a Turn waits for you to connect accounts, it also returns `authorizations`, with one `label` and `url` for each account. Pass a `cursor` as `after` to get the messages after that point instead of the last reply. Each result has a new `cursor`. `listThreadMessages` returns the user and assistant messages, newest last, 10 at a time by default. Pass its `nextCursor` as `before` to read older messages. Tool calls are not included.

A message lists the name, type, and size of its files in `attachments`. Files that Junior sends are an assistant message with no text. The last assistant reply in `getThread` also lists the files that Junior sent in the same Turn. These tools do not return what is in a file: open the Thread's `url` to read it.

Archive and rename apply to everyone in the Thread. A rename changes only the title that Junior shows, not the Slack thread, and later Turns keep it. Join, Leave, pin, the auto-archive choice, and read position are yours. `leaveThread` removes a Thread from your feed. In a private Thread, it also ends your access, and only another Participant can invite you back. `joinThread` puts a public Thread in your feed again. Your next mention of Junior in a Thread also joins you. When the last Participant leaves, the Thread is archived for everyone. But when any person pins a Thread or turns its auto-archive off, auto-archive does not archive it. `archiveThreads` archives or restores the Threads that you list. With `filter: "done"`, it archives your done Threads once, the same as **Archive done now** in Settings. `markThreadRead` marks every message read when you omit `lastReadSeq`.

`createThread` starts a private Thread by default. Pass `title` to name it. When you omit `title`, Junior generates one from the message. `createThread` and `sendMessage` return when Junior accepts the message, not when Junior answers. Both return the messages that no Turn has read yet. A message sent while a Turn runs waits for that Turn. To add it to the running Turn at its next safe step, pass `delivery: interrupt` to `sendMessage`. Your message has the same `messageId` in these results and in the transcript. To read the reply, call `getThread` with `after` set to the returned `cursor`. Call it again with the newest `cursor` until `turnActive` is false and `hasMore` is not set. `turnActive` is true while a Turn runs or waits to start. `status` is the Thread's own status: `idle`, `working`, `needs_input`, `failed`, `done`, or `stopped`; see [Thread Lifecycle](/concepts/threads/lifecycle/). Everyone sees the same status. `treeState` rolls up the status of the Thread and its child agents: `needs_input`, then `failed`, then `working`, then `idle`, and else `stopped` or `done`. A list should show `treeState`, not `status`. To retry a send without sending the message twice, pass the same `idempotencyKey`.

A client on MCP protocol `2026-07-28` with the MCP Events extension, such as Claude Code with MCP Events turned on, can subscribe to the `thread.updated` event instead of calling `getThread` again and again. It needs `conversations:read`. Pass the `threadId`, and a `cursor` from `getThread`, `sendMessage`, or `createThread` to start after that point. Each event has a new user or assistant `message`, or `turnEnded` with the `turnId` and its `outcome`: `succeeded`, `no_reply`, `blocked`, or `failed`. `blocked` means the Turn waits on you. With `inbox_items:read`, the `inbox_item.added` event sends each new open Inbox item for you, for Everyone, or for no one, as `getInboxItem` returns it. It does not send an item that is assigned to you later, or an item that closes before the next poll. Use `searchInboxItems` to read the full list. Both events use poll delivery only.

`stopThread` stops the running Turn and drops the messages that wait for it. `cancelQueuedMessages` drops the waiting messages and lets the running Turn continue. Neither tool starts a new Turn. Inbox item and Automation results include a dashboard link. Answer an Inbox item there.

`getAutomation` returns the Automation, its `settings`, and its newest runs. `listAutomationRuns` returns the runs newest first, one page at a time: pass `nextCursor` as `cursor` to read the next page. Pass a run's `threadId` to `getThread` to read what it did. `updateAutomation`, `setAutomationLifecycle`, and `activateAutomationVersion` need the `kind` and `revision` of `settings`, and return the new settings. A change fails when the Automation changed after you read it: read it again first. `updateAutomation` changes only the fields that you pass. A new `trigger` replaces the saved trigger and its filters. Anyone who can see an Automation in a public channel can change it. Only its creator can turn on creator credentials, and a change by someone else switches it to Junior's own access. These tools cannot move an Automation to another channel: ask Junior in Slack.

`createAutomation` makes you the creator of a scheduled or event Automation. Its `destination` must be a public Slack channel that Junior is in. To create an Automation in a private channel or a DM, ask Junior there. `outcomes` with `current_conversation` post to that channel. Pass a new `idempotencyKey` for each Automation. A retry with the same key returns the Automation that the first call created. After you delete a scheduled Automation, its key cannot create another one: use a new key.

## Access and tokens

- A connection keeps the scopes that you allowed. To change them, connect the client again.
- Access tokens last 1 hour. Your client refreshes them for you. Each refresh token works once.
- A connection ends 30 days after you allow it, even when the client refreshes its tokens. Then connect the client again.
- Each request checks the [allowed domains](/reference/config-and-env/#allowed-domains) again. If your domain is removed, the connection stops working.
- Personal tokens do not work on `/api/mcp`. Only tokens from this OAuth flow work.

## Troubleshooting

| Symptom                              | Cause and fix                                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404` on `/api/mcp`                  | The dashboard is disabled, or it does not require sign-in. Configure the [dashboard](/operate/dashboard/) with sign-in required.                    |
| "This app cannot connect"            | The client did not send a valid CIMD client ID, or its redirect URI is not in its metadata document. Update the client, or use another client.      |
| "This sign-in request expired"       | The request is older than 10 minutes or was already used. Start the connection again from the client.                                               |
| The client asks you to connect again | The connection reached its 30-day limit, or Junior revoked it. Authenticate again.                                                                  |
| A tool is missing from the client    | The connection does not have the scope of that tool. Connections made before a scope existed do not get it. Authenticate again and allow the scope. |

## Next step

Read [Threads](/concepts/threads/) to learn which Threads you can see and why.
