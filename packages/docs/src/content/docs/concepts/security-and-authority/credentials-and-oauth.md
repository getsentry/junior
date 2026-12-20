---
title: Credentials & OAuth
description: How Junior uses connected accounts without exposing secrets to the model or sandbox.
type: conceptual
summary: Understand connected accounts, private OAuth, and automation-scoped access.
prerequisites:
  - /concepts/security-and-authority/
related:
  - /concepts/automations/
  - /extend/sentry-plugin/
  - /operate/security-hardening/
---

Junior uses connected accounts only when a provider request needs them. It does not preload provider access for an entire Thread.

## Credential Handling

When sandbox traffic reaches a domain registered by a plugin, Junior fetches a short-lived credential and adds it at the host proxy.

- Long-lived tokens stay outside the model and sandbox.
- Only registered provider domains can receive credentials.
- Junior matches the request domain instead of guessing from command text.
- Missing identity or credential context blocks the request.

A plugin can also use a bot credential that no person owns. With a [workload identity credential](/extend/workload-identity/), Junior trades its deployment OIDC token for a short-lived Google Cloud or Azure token on the host.

## User and Automation Access

The current user is the default credential owner. Their account can be used only within the active turn and provider scope.

Scheduled and event automations run as Junior, not as the creator. A automation may use the creator's connected account when access was delegated to that exact automation. The delegation does not apply to other automations or Threads.

## OAuth

When a user needs to connect an account:

1. Junior sends that user a private, short-lived authorization link.
2. The provider returns the user to Junior after approval.
3. Junior stores the grant and resumes the blocked turn.

Authorization links are single-use and tied to the user, provider, and Thread. The authorization finishes only in the browser that opened the link. Expired, replayed, or mismatched callbacks are rejected.

## Common Failures

- the user has not completed OAuth
- the connected account cannot access the target
- the plugin or OAuth client is misconfigured
- no registered provider owns the request domain

Junior asks the user to reconnect when access is missing or stale. Users should never paste tokens into Slack.

## Next Step

Read [Data & Privacy](/concepts/security-and-authority/data-and-privacy/) for what Junior stores and who can see it, or configure a provider such as the [Sentry Plugin](/extend/sentry-plugin/).
