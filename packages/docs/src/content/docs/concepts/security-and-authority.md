---
title: Security & Authority
description: How Junior decides who can act, what can run, and what stays blocked.
type: conceptual
summary: Understand how Junior limits actions, credentials, and data access.
prerequisites:
  - /concepts/threads/
related:
  - /concepts/security-and-authority/guardian/
  - /concepts/security-and-authority/credentials-and-oauth/
  - /concepts/security-and-authority/data-and-privacy/
  - /operate/security-hardening/
---

Junior can read data and take action through connected tools. Its security model limits which actions can run, whose account can be used, and where results go.

## Security Boundaries

| Boundary     | How it works                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity     | The current user drives the turn. Thread history, display names, and channel membership do not grant access.                                                                    |
| Destination  | Replies and files stay bound to the active Thread. See [Data & Privacy](/concepts/security-and-authority/data-and-privacy/).                                                    |
| Credentials  | Provider access is short-lived and belongs to the current user or an exact task delegation. See [Credentials & OAuth](/concepts/security-and-authority/credentials-and-oauth/). |
| Execution    | User-influenced commands run in an isolated sandbox. Long-lived secrets stay on the host.                                                                                       |
| Capabilities | Junior loads only the plugins configured by the app operator. [Skills](/concepts/skills-and-plugins/) cannot add credentials or runtime access.                                 |

Junior rejects work when required identity or destination context is missing.

## Action Review

A reviewer called **Guardian** checks each action that can change something outside Junior's sandbox, immediately before it runs. It allows the action, asks a person in the Thread to confirm it, or denies it. Any person in the Thread can authorize an action. Guardian does not receive credential values, and it works alongside fixed controls such as provider permissions, tool validation, and credential scope. See [Guardian](/concepts/security-and-authority/guardian/).

## Limits

- Provider permissions still apply. Junior cannot create access the connected account does not have.
- Plugins run as trusted application code. Review plugin code and manifests before enabling them.
- A sandbox limits command execution, but it is not durable storage.
- Do not put secrets or private customer data in Slack messages.
- Review consequential changes before merging or deploying them.

## Next Step

Read [Guardian](/concepts/security-and-authority/guardian/) to see how each action is reviewed. Operators should also review [Security Hardening](/operate/security-hardening/).
