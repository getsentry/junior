---
title: Threads
description: How Junior groups work, keeps context, and decides who can see it.
type: conceptual
summary: Understand Threads, turns, visibility, and Slack thread behavior.
prerequisites:
  - /start-here/using-junior/
related:
  - /concepts/threads/lifecycle/
  - /concepts/threads/execution-model/
  - /concepts/security-and-authority/data-and-privacy/
---

A **Thread** is Junior's durable unit of work. In Slack, one Thread usually maps to one Slack thread.

## Threads and Turns

A Thread contains messages, execution state, and the history needed to continue work. A **turn** starts with a request and ends with a reply, an intentional no-reply, or a failure.

A turn may pause and resume without starting a new Thread. Junior can also shorten its working history to fit the available context without changing the Slack transcript.

## Lifecycle

A Thread starts `working` when it gets input. Then it may need a person, fail, wait, or finish, and a person can stop it or archive it. Its status shows where it is, and lists and Spaces roll up the status of its child agents. See [Thread Lifecycle](/concepts/threads/lifecycle/).

## Slack Behavior

- Mention Junior to start work in a channel thread.
- Follow-ups stay in the same Thread after Junior joins.
- Replies return to the same thread.
- Keep one task per thread. Start a new thread when the goal changes.
- Use public channels for shareable work and DMs for private work.

Messages are processed in order. A new message from a person steers active work. See [Execution Model](/concepts/threads/execution-model/#turns-and-ordering).

## Visibility

Thread privacy follows its Slack destination:

- public channels follow workspace and dashboard access rules
- private channels and DMs stay private
- missing visibility is treated as private

Child work, generated files, and plugin records inherit the Thread's visibility. Transcript access does not grant connected-account access or task ownership.

## Context

Junior uses the current thread, selected skills and files, and results from the active work. It never reads other private Threads. See [Data & Privacy](/concepts/security-and-authority/data-and-privacy/#visibility).

An installed Memory plugin may add scoped recall. It does not provide unrestricted access to every Thread.

## Next Step

Read [Thread Lifecycle](/concepts/threads/lifecycle/) to follow a Thread from its first turn to done.
