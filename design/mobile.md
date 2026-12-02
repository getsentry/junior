# Mobile

The Junior app for iPhone and iPad. It does what the dashboard does, with
the layouts and gestures that people know from iOS. On iPad, a list shows
beside the open item. On iPhone Duo, the list and the open item show on
the two sides of the fold. Junior can also reach you outside the app,
through notifications, widgets, and other parts of iOS.

## Intent

- You can do all of your Junior work in the app. It is not a small view of
  the dashboard. A task that the app cannot do yet is a gap, not a choice.
- The app is for a quick look and a quick action. The first screens are
  things like Inbox, Leads, and Spaces. They show what waits on you before
  the detail of the work.
- In a Conversation, the transcript shows the messages first. The model's
  reasoning and its tool calls stay closed until you open them.
- You can write while you are offline or while the server is down. The app
  keeps your drafts until you send them.
- The app uses iOS to reach you where the dashboard cannot, such as with
  notification actions and replies, Live Activities, widgets, the share
  sheet, and Siri.

## Rules

- The app uses only the MCP server and its OAuth sign-in. It acts with
  your own access, the same as the dashboard.
- The app uses the same words and states as the dashboard. For example,
  "Needs you" means an open Inbox item that waits on you
  ([Inbox](./inbox.md)).
- A notification comes only for an Inbox item that waits on you. Progress
  and status changes do not send a notification.
- On a locked device, notifications, widgets, and Live Activities show no
  message content.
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

- Some tasks open the dashboard, because MCP cannot do them yet. For
  example, you cannot answer an Inbox item or change an Automation in the
  app. This breaks the goal that you can do all of your work in the app.
- The app does not keep drafts. You lose the text in a message box when
  you leave its screen or the app closes. The app does not show when the
  device is offline or when it cannot reach the server, and a message that
  you send then fails. This breaks the offline goal and the rule that a
  message waits until the connection comes back.
- Junior cannot reach you outside the app. The app has no push
  notifications, Live Activities, widgets, share sheet, or Siri. This
  breaks the goal that the app uses iOS to reach you where the dashboard
  cannot.
- The app cannot tell when it is too old for the server. A change that it
  cannot read shows a general error, and the app never asks you to update
  it. This breaks the rule for an app that does not match the server.
- Some reply content is lost in the app. Images, object and Automation
  cards, and files that Junior sends do not show. Slack user and channel
  mentions show as raw markup. This breaks the rule that a reply construct
  uses a fallback that keeps its content.
