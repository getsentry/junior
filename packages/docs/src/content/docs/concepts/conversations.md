---
title: Conversations
description: How Junior groups work, keeps context, and decides who can see it.
type: conceptual
summary: Understand conversations, turns, visibility, and Slack thread behavior.
prerequisites:
  - /start-here/using-junior/
related:
  - /concepts/execution-model/
  - /concepts/security-and-authority/
  - /concepts/data-and-privacy/
---

A **conversation** is Junior's durable unit of work. In Slack, one conversation usually maps to one thread.

## Conversations and Turns

A conversation contains messages, execution state, and the history needed to continue work. A **turn** starts with a request and ends with a reply, an intentional no-reply, or a failure.

A turn may pause and resume without starting a new conversation. Junior can also shorten its working history to fit the available context without changing the Slack transcript.

## Lifecycle

A conversation starts `working` when it gets input. Then it may need a person, fail, wait, or finish, and a person can stop it or archive it. Its status shows where it is, and lists and Spaces roll up the status of its child agents. See [Conversation Lifecycle](/concepts/conversations/lifecycle/).

## Slack Behavior

- Mention Junior to start work in a channel thread.
- Follow-ups stay in the same conversation after Junior joins.
- Replies return to the same thread.
- Keep one task per thread. Start a new thread when the goal changes.
- Use public channels for shareable work and DMs for private work.

Messages are processed in order. A new message from a person is a new instruction, and it steers active work at the next safe point. Other input, such as Events, waits for the current turn to finish.

## Visibility

Conversation privacy follows its Slack destination:

- public channels follow workspace and dashboard access rules
- private channels and DMs stay private
- missing visibility is treated as private

Child work, generated files, and plugin records inherit the conversation's visibility. Transcript access does not grant connected-account access or task ownership.

## Context

Junior uses the current thread, selected skills and files, and results from the active work. It never reads other private conversations. See [Data & Privacy](/concepts/data-and-privacy/#visibility).

An installed Memory plugin may add scoped recall. It does not provide unrestricted access to every conversation.

## Next Step

Read [Execution Model](/concepts/execution-model/) for pauses and retries, or [Data & Privacy](/concepts/data-and-privacy/) for storage and access rules.
