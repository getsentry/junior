---
title: Reliability Runbooks
description: Symptom-driven runbooks for production incidents.
type: troubleshooting
prerequisites:
  - /operate/observability/
related:
  - /start-here/verify-and-troubleshoot/
  - /reference/handler-surface/
---

## Webhook ingress failures

Question: are webhook requests accepted and routed correctly?

Check:

- `event.name:webhook.handler.failed`
- `event.name:webhook.response.unsuccessful`
- `span.op:http.server url.path:"/api/webhooks"`

## Queue callback failures

Question: are messages enqueued and processed successfully?

Check:

- `event.name:conversation.work.failed OR event.name:conversation.work.recovery.failed`
- `event.name:conversation.work.pending.requeued OR event.name:conversation.work.lease_expired.requeued OR event.name:turn.sweep.requeued`
- `event.name:conversation.work.dead_lettered`
- `event.name:turn.placement.held_for_main OR event.name:conversation.work.nudge.deferred`
- `event.name:agent.continue.schedule.failed OR event.name:agent.continue.lock.busy`
- `span.op:[queue.publish,queue.process]`

Split any of these by engine with `app.turn.engine:main` or `app.turn.engine:core`.

## Turn execution failures

Question: are assistant turns timing out or failing due to provider/tool issues?

Check:

- `event.name:agent.turn.timed_out`
- `event.name:agent.turn.execution.failed OR event.name:conversation.work.retry.exhausted OR event.name:agent.turn.provider_error`
- `span.op:gen_ai.invoke_agent`

`agent.turn.started`, `agent.turn.completed` and `agent.turn.failed` are logged only in development, on both engines.

## Tool failure hotspots

Question: which tools fail most and why?

Check:

- `event.name:agent.tool_call.failed`
- `event.name:agent.tool_call.input_invalid`
- `span.op:gen_ai.execute_tool`

## Recovery order

1. Confirm release boundary where failures started.
2. Triage highest-error symptom first (webhook, queue, turn, tool).
3. Apply rollback/hotfix.
4. Re-run health + Slack-thread verification.

## Next step

Use [Verify & Troubleshoot](/start-here/verify-and-troubleshoot/) for first-response checks, then return to [Observability](/operate/observability/) to confirm recovery.
