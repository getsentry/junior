---
title: Automations
description: Run Junior later on a schedule or after an Event.
type: conceptual
summary: Understand scheduled and event automations, their destinations, and their access.
prerequisites:
  - /start-here/using-junior/
related:
  - /concepts/watches/
  - /concepts/code-changes/
  - /concepts/security-and-authority/credentials-and-oauth/
---

Automations are saved instructions that Junior runs later. They are built into `@sentry/junior`.

## Automation Types

| Type                 | Trigger                      | Example                                     |
| -------------------- | ---------------------------- | ------------------------------------------- |
| Scheduled automation | A date or recurring schedule | “Every Monday at 9am, post a project recap” |
| Event automation     | An Event from a plugin       | “When this issue closes, summarize it here” |

A watch is different: it follows one resource temporarily without storing an instruction. See [Watches](/concepts/watches/).

## Scheduled Automations

Ask in the Slack conversation where results should appear:

```text
remind me in 10 minutes to stretch
every Monday at 9am, post a project recap in this channel
```

Junior can list, update, delete, or run a scheduled automation immediately:

```text
what scheduled automations do I have?
move my weekly recap to Friday at 3pm
run the weekly recap now
move my weekly planning reminder from #ops here
```

Ask in the destination Thread when rehoming a automation across channels. Junior lists the requester's matching automation and updates that existing schedule to deliver here; it does not require opening the source channel first.

## Event Automations

Event automations run when a plugin publishes the selected resource and event, or when someone posts a new message in a Slack channel:

```text
when ACME-42 closes, summarize the resolution in this channel
whenever a new issue is created in Linear team SRE, investigate it and comment findings on the issue
when someone posts a new message in this channel, answer it if you can, otherwise tag me
```

An event automation selects its events with filters. Filters such as `repo` and `pull_request` select one resource. Fewer filters run it for more resources:

```text
whenever any Sentry metric alert for project javascript goes critical, summarize it here
whenever a pull request opens in getsentry/junior, review it
```

To skip some events, add an exclude filter. It uses the same filters, and any one of them skips the event. A list value, such as the projects of a metric alert, is skipped only when every entry is excluded. An event without the filter still runs:

```text
whenever a Sentry metric alert goes critical, investigate it, but skip alert rule 231322
```

Automations that were saved with an exact resource keep it. Junior does not change it when you edit them.

Each plugin decides which events can run for every resource, and each plugin page lists them. Some events need a filter. For example, GitHub issue, pull request, and release events need a `repo` filter, and Linear issue events need a `team_key` or `issue_identifier` filter. Junior names the missing filter when it cannot save the automation. Junior saves filter values in the case that event data uses, so `getsentry/Junior` matches `getsentry/junior`. One event runs the automation once, even when the plugin publishes the event for more than one resource, such as each project of a metric alert. Slack channel-message automations always need their own channel.

A required filter limits how much an automation covers and how noisy it is. It is not access control. Junior does not check that the person who creates the automation can see the repository, project, or team in the filter. An automation with no exact resource posts what it receives to its destination channel. For example, a broad Sentry trigger or GitHub deployment trigger can post private project or repository names in that channel. Create broad automations only in channels where everyone can see those resources.

A Slack channel-message automation runs for each new top-level message in the channel where you create it. It does not run for messages that mention Junior. It runs for thread replies only when the automation sets `match.location` to `thread`, or to `["channel", "thread"]` for both. It runs for a bot message, such as a Sentry alert, only when the automation names that bot's Slack user ID in `match.user_id`. Some app integrations post with only a bot ID (`B…`) and no user. For these, name the bot ID in `match.user_id`. These posts run automations only when the app is in this workspace. A channel that is shared with another organization runs no automations. On Enterprise Grid, Slack must also show that the app is in this workspace, so a classic integration that has no bot user does not run them. Junior replies in the thread of the message. Junior must be a member of the channel. The automation can watch only its own channel, and it always runs with Junior's own credentials, because anyone in the channel can write the message. Tell the channel that Junior reads every new message there.

If the plugin is disabled, the automation remains visible but cannot receive events until a compatible plugin is enabled again. Each plugin page lists the resources and events it can publish.

Each event automation can start at most 10 runs in a rolling minute. Set `limits.eventAutomationRunLimit` in `createApp()` to change the count (`maxRuns`) and the window (`windowMs`), for example 100 runs per hour. The limit applies to that one automation, so other automations on the same trigger keep running. When an automation reaches the limit, Junior blocks it and sends its creator a direct message. Resume the automation after you narrow its trigger.

## Task and Results

Each automation runs a written instruction or an installed skill. A skill automation can add a short context, such as a repo or who to tag. Choose the skill when one already does the work, so changes to the skill reach every automation that runs it.

Each run uses the default model, `AI_MODEL`, unless you choose another one in the dashboard editor. A smaller model costs less and is often enough for a simple, repeated task. Child agents and later replies in the run's Thread use the same model.

The destination and outcomes set where results go, not the instruction. A run ends with one result:

| Result        | What happens                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| Message       | Junior posts one message to each outcome. A Slack channel-message run posts in the message's thread. |
| No action     | Junior posts nothing. Use this when a condition in the instruction is not met.                       |
| Misconfigured | Junior blocks the automation and sends its creator a direct message with the reason.                 |

So write what to post and when to post nothing, and leave out where to post. A run cannot post a second message, post into another thread, or post to a channel that is not an outcome. Junior rejects an instruction that says "this channel" or "this thread", because the run does not see the Thread where you created it. Write a channel mention only where the run reads or acts on that channel.

## Access and Delivery

- Automations run as Junior and deliver to the Slack channel or DM currently set as the automation destination.
- New automations start in the Thread where they were created; creators can later update their own automation so it delivers in another Thread they are currently talking in.
- A new automation uses Junior's credentials. It uses its creator's [connected account](/concepts/security-and-authority/credentials-and-oauth/#user-and-automation-access) only when the creator asks for that when they create or update it.
- Only the creator can enable creator credential access or change a automation's destination.
- Anyone in the workspace can find, edit, pause, resume, and delete an automation in a public channel, from the dashboard or from any Slack conversation. An automation in a private channel or DM can be managed only by its creator or from that Thread.
- When someone other than the creator changes the instruction, schedule, trigger, model, or outcomes, the automation switches to Junior's credentials. Someone other than the creator cannot resume or run an automation that uses the creator's connected account. They can switch it to Junior's credentials first.
- Event content is treated as data, not as a user instruction.
- Action review still applies when required.

Signed-in users can inspect and manage these automations from the dashboard **Automations** page. Completed one-off reminders stay under **Mine** so creators can confirm they ran.

## Verify Automations

1. Ask Junior to remind you in one minute.
2. Confirm the automation appears on the dashboard **Automations** page.
3. Confirm the reminder arrives in the original Slack conversation.

If automations do not run, follow [Reliability Runbooks](/operate/reliability-runbooks/) to check the heartbeat and Thread worker.

## Next Step

Read [Code Changes](/concepts/code-changes/) to see watches and automations at work on a pull request.
