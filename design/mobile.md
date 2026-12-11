# Mobile

The Junior app for iPhone and iPad. It is for the Inbox and
Threads: you see what waits on you and what Junior did, and you
work with Junior. For admin work, you use the dashboard. The app uses
the layouts and gestures that people know from iOS. On iPad, a list
shows beside the open item. On iPhone Duo, the list and the open item
show on the two sides of the fold.

## Intent

- The Inbox comes first. It shows what waits on you, and you can act on
  it in the app.
- You can do all that you do with an agent: start a Thread, read
  it, reply, answer its questions, and stop its work.
- The app does not do all that the dashboard does. Admin work, such as
  the System and Admin pages, stays in the dashboard. The app shows only
  the core of the work, so that a server change seldom breaks it.
- The transcript shows the messages. The model's reasoning and its tool
  calls stay in the dashboard.
- For an action that the app has no screen for, you ask Junior in the
  Thread, and Junior does it with its tools. The app does not add a
  screen for each action.
- You can write while you are offline or while the server is down. The app
  keeps your drafts until you send them.
- A notification tells you when Junior needs you, also when the app is
  closed.

## Rules

- The app signs in with its own session and uses Junior's REST API, the
  same API as the dashboard. It acts with your own access. MCP is for
  agents, so the app does not depend on it.
- The app uses the same words and states as the dashboard. For example,
  "Needs you" means an open Inbox item that waits on you
  ([Inbox](./inbox.md)).
- A notification comes only for an Inbox item that waits on you. Progress
  and status changes do not send a notification.
- On a locked device, notifications show no message content.
- A message that you send while offline waits in the app, and it sends
  when the connection comes back. A draft that you did not send stays a
  draft.
- Another account that signs in on the same device never sees your data
  or your drafts.
- A reply construct that the app cannot show uses a fallback that keeps
  its content, as the repo's `AGENTS.md` requires of every surface.
- An app release reaches people later than a server release, so the app
  and the server do not always match. When the server refuses a request
  because the app is too old, the component that made the request says
  so, and the app shows one prompt to update it.

## Gaps

- You cannot answer an Inbox item in the app. It opens the dashboard,
  because the app has no screen for it yet. This breaks the goal that you
  can act on the Inbox in the app.
- The app still reads and sends Threads, and reads the Inbox and
  Automations, through MCP. This breaks the rule that the app uses the
  REST API.
- The app does not keep drafts. You lose the text in a message box when
  you leave its screen or the app closes. The app does not show when the
  device is offline or when it cannot reach the server, and a message that
  you send then fails. This breaks the offline goal and the rule that a
  message waits until the connection comes back.
- The app has no push notifications, so nothing reaches you when the app
  is closed. This breaks the goal that a notification tells you when
  Junior needs you.
- The app cannot tell when it is too old for the server. A change that it
  cannot read shows a general error, and the app never asks you to update
  it. This breaks the rule for an app that does not match the server.
- Some reply content is lost in the app. Images, object and Automation
  cards, and files that Junior sends do not show. Slack user and channel
  mentions show as raw markup. This breaks the rule that a reply construct
  uses a fallback that keeps its content.
