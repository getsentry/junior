# Who decides when Junior posts?

A Turn can finish while a Request still has work in flight. For example,
when billing fixes CI, Alex still needs a decision on search and the result
for all four services. The Lead keeps the Request open until it can deliver
that result. A later review belongs to billing.

[Replay the 18 events](index.html) in Slack, a Space, or Activity. The
middle rows apply rules inspired by other tools to the same fictional work.
Their post counts are examples. No vendor ran this benchmark.

## What to borrow

| Source | Documented behavior | Application in Junior |
| --- | --- | --- |
| [Codex App Server](https://developers.openai.com/codex/app-server/) | An agent message can carry a phase, including commentary, a partial answer, or a final answer. The server separately reports when the Turn ends. | Keep intermediate text available for inspection. A Turn ending cannot tell us which Request it satisfies. |
| [Codex in Slack](https://learn.chatgpt.com/docs/third-party/slack) | A start message can offer the requester controls to follow or cancel the work. | Keep a path to the work. In a Space, expand the row of child agents to follow one. |
| [Claude Code](https://code.claude.com/docs/en/sub-agents) and the [Agent SDK](https://code.claude.com/docs/en/agent-sdk/user-input) | A subagent works in its own context and reports back. The SDK distinguishes a question for the person from tool approval. | Collect child reports in the Lead. Route a card answer to the child that asked. Keep action review separate. |
| [Claude Tag](https://claude.com/docs/claude-tag/users/when-claude-responds) | A reaction confirms receipt. A working indicator shows an active session. | Show receipt on the original Message and work state on the Thread. Neither needs a post. |
| [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/activity-log.md) | Zen hides intermediate messages and tool calls. Questions, approvals, and errors stay visible. | Use the filter in the replay to see the effect on Activity. A display preference cannot prevent a Slack notification. |
| [forkT coordinator](https://github.com/sergical/forkT/blob/v0.2.10/apps/server/src/project/forkCoordinatorInstructions.ts) and [handoff code](https://github.com/sergical/forkT/blob/v0.2.10/apps/server/src/project/ProjectHandoffReturns.ts) | The host posts a linked project result or blocker. Main knows the person already saw it. | Give one component responsibility for delivery. A card records the choice, so the Lead can omit a confirmation. Combine child results when the person asked for one outcome. |

## Why use a reply tool?

[OpenClaw's visible replies](https://docs.openclaw.ai/gateway/config-channels/mention-gating-and-history)
are the closest match. Its optional `message_tool` mode keeps unsent text
private and retries once when an answer is due. With
[private child results](https://docs.openclaw.ai/tools/subagents/announce),
a parent can finish reviewing work silently and still owe someone a reply.

For Junior, use a typed `reply` call. Its text and Request ids travel together.
A phase alone cannot tell Junior which Request to close. A special string
for silence lets a forgotten marker send a draft. A required decision object
at the end of every Turn would duplicate the card and delegation results
Junior already records.

The hard case is a model that says “as above” after writing the useful answer
in a draft. The [Lead eval](../../packages/junior-evals/evals/agent/lead.eval.ts)
checks the delivered text. For the question about two and a half hours,
the one post must contain 150. A correct number in Activity earns no credit.
If both attempts omit an answer, Junior leaves the Request open. It never
copies a private draft into the chat.

## What the experiment checks

- Every person's accepted Message opens a Request. The Lead gets the open
  Requests and child reports, even when an update starts the Turn.
- The model can end silently. A person's Turn gets one reminder if it produced
  no answer, reaction, question, or work. A reaction alone can close a Request.
- Only `reply` supplies the public answer. Its text must make sense to a
  person who never looked at Activity. The Lead marks the Requests it answers
  in `done` or `failed`. Code applies the outcome after delivery. Stopping
  work clears its receipts and leaves earlier results intact.
- A burst of child updates uses the [issue's two-second window](https://github.com/getsentry/junior/issues/5736).
  Updates can join a running update for the same Actor. Children own their Watches.
- [Slack session status](https://docs.slack.dev/reference/methods/agents.sessions.setStatus/)
  takes a state. A Space can show more detail using stored work and the
  checks the viewer can see. A missing check result never counts as green.

## Try it in the fork

Open the replay as a local file. No service or credentials are needed.
To inspect the dashboard fixture, run the example app with sample data.

```sh
JUNIOR_DASHBOARD_MOCK_CONVERSATIONS=true pnpm dev
```

Open **Billing migration**. Expand the child agents, open a child, and use
**Open activity** in the Thread menu to see the full history. The fixture
uses sample replies.

For a trial in Junior, use **New Space** beside **Spaces**. Choose
**Private** and **Coordinator**. Send the prompt in the main Thread of
that Space. Both Turn engines support the Lead. Leave `turn.engine` as is.
Keep the other Spaces and Slack channels at their current settings.

```text
Draft a short launch announcement for Acorn, a fictional app. Start two background Tasks in parallel.

- Ask one to write a line about the new CSV export on the Billing page.
- Ask the other to explain that existing reports won’t change.

Ask me to choose the launch day with Tuesday and Thursday buttons. Once I choose, give me one announcement here with both facts and the day I picked.

Use only the facts above. This is a draft. Don’t access files or external services, publish anything, or schedule a send.
```

Pick **Thursday**, then **Send**. Look for two child agents, one question, and
one announcement that includes Thursday and both facts. The receipt
changes from 👀 to ✅. There should be no message about starting work
or waiting. Archive the trial Space when you finish.

The experiment applies to all Coordinator Spaces, including existing ones.
An ordinary Space keeps the usual behavior. For an optional Slack trial,
ask Junior in an ordinary thread in a test channel to set `lead.enabled`
to `true` for that channel. Start a new thread there. To stop creating
Leads, set the value to `false` in the original thread. Existing Threads
keep their kind.

With the repository's test services available, run the SDK case on both
Turn engines.

```sh
pnpm --filter @sentry/junior exec vitest run tests/integration/parity/leads.test.ts -t 'four-service SDK'
```

This uses scripted model responses and simulated Slack. It checks the
single question, the answer route, one combined reply, and the receipt.
It does not measure how often a live model chooses silence or verifies a
child's claim. The [Lead evals](../../packages/junior-evals/evals/agent/lead.eval.ts)
test the model's choices separately.
