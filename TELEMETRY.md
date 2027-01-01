# Telemetry

Stable telemetry names and the pivots for a Junior investigation.
`policies/observability.md` owns the naming rules. The owner in the Domains
table documents its attributes and how to read them. Paths are under
`packages/junior/src/` unless they name a package.

## Investigation Pivots

| Pivot                               | Meaning                      | Found in                    |
| ----------------------------------- | ---------------------------- | --------------------------- |
| `event_id`                          | captured Sentry error        | failure notice in Slack     |
| `trace_id` / `span_id`              | one trace / one span         | errors, logs, spans         |
| `sentry.trace.parent_span_id`       | span that wrote a log        | logs                        |
| `gen_ai.conversation.id`            | Conversation                 | Slack footer, logs, spans   |
| `app.conversation.root_id`          | root Conversation            | Turn logs and spans         |
| `gen_ai.conversation.tree`          | Conversation ids from the root to this one, joined by `~` | Turn logs and spans |
| `messaging.message.conversation_id` | Slack thread                 | logs, spans                 |
| `messaging.message.id`              | Slack message ts or queue id | logs, spans                 |
| `messaging.destination.name`        | Slack channel or queue topic | logs, spans                 |
| `event.name`                        | one stable event structure   | logs                        |
| `gen_ai.tool.name`                  | tool                         | `gen_ai.execute_tool` spans |
| `gen_ai.request.model`              | model                        | `gen_ai.chat` spans; the Turn's model on its other spans, logs, and errors |
| `gen_ai.agent.name`                 | agent: the bot name, or a side call's prompt name | `gen_ai.chat` spans; the bot name on a Turn's other spans, logs, and errors |
| `gen_ai.response.id`                | AI Gateway generation id     | `gen_ai.chat` spans         |
| `service.instance.id`               | one Junior process           | logs, spans                 |
| `user.id`                           | accountable person           | logs, spans, errors         |
| `app.credential.provider`           | auth provider                | auth logs                   |
| `app.task.id` / `app.task.run.id`   | automation / one run         | task lifecycle logs         |
| `app.dispatch.id`                   | agent dispatch               | task and dispatch logs      |
| `app.inbox_item.id`                | Inbox item                  | Inbox, delivery logs  |
| `app.turn.id` / `app.turn.step_seq` | core Turn / one of its steps | core step spans and logs    |
| `app.turn.source_kind`              | Source kind that started a Turn, such as `slack`, `web`, `event`, `parent_message` or `scheduled_automation` | `chat.turn`, `gen_ai.invoke_agent`, and the `gen_ai.*` spans in the Turn |
| `app.event.event_type`              | on a Turn's spans: the types of its Events, sorted and comma-joined, such as `agent.update` or `timer.fired` | same spans as `app.turn.source_kind` |
| `vcs.change.id`                     | Code change number           | code change record spans    |

- `gen_ai.conversation.id` also names child agents. Count root Conversations
  by `app.conversation.root_id`.
- Sentry links a child agent to its parent by `gen_ai.conversation.tree`. In an
  id, `%` is `%25` and `~` is `%7E`. `gen_ai.conversation.tree:"<tree>~*"`
  finds all Conversations below one.
- Each provider event records a Code change again. Count Code changes by
  `vcs.provider.name`, `vcs.repository.name`, and `vcs.change.id`.
  `vcs.change.state` is `open`, `closed`, or `merged`.
- A fire Conversation uses `agent-dispatch:<dispatch_id>` as
  `gen_ai.conversation.id`.
- Production keeps only warnings and audit info events (`app.log.audit:true`),
  so most diagnostic counts are span attributes.

## Identity and Audit

Runs, resumes, and the sandbox egress proxy bind the same identity
attributes. Nested logs and spans inherit them.

- `user.*`: the accountable person. For a system Actor, this is the owner of
  delegated credentials, such as the Automation creator.
- `app.actor.type` (`user` or `system`), `app.actor.id`: who acted.
- `app.credential.allowed_when`, `app.task.id`: why delegated credentials were
  allowed, and for which Automation.
- `app.source.kind`, `app.task.id`, and `app.task.run.id` name the run Source.
- Each egress decision logs one event with `app.egress.policy.decision`
  (`allowed` or `denied`). A denial adds `app.sandbox.egress.policy.reason`.
- `sandbox.egress.upstream.requested` (audit) is each forwarded request.
  `app.credential.account` is `actor` (a person's OAuth token) or `app` (a
  credential that Junior owns). Plugins add `app.<provider>.*` facts, such as
  `app.github.repository`.
- `mcp.tool_call.completed` (audit) is each successful MCP tool call.
  `app.credential.account` is `service_account` or `actor`.
  `app.mcp.client_id` is the agent that made the call through the MCP gateway.
- `oauth.callback.completed` and `mcp.oauth_callback.completed` (audit): a
  person connected an account, and Junior now holds their token. The plugin
  flow adds `app.credential.provider_account_id` and `app.credential.scope`.
  `dashboard.credential.unlinked` (audit) is a disconnect.
- A personal sign-in link finishes only in the browser that opened it. Each
  refusal is a warning: `oauth.gateway.owner_mismatch` (the signed-in User is
  not the person Junior sent the link to), `oauth.gateway.opened_elsewhere`
  (another browser opened the link first), and
  `oauth.callback.browser_mismatch` (the provider callback came to a browser
  that did not open the link; has `app.credential.provider`). After one of the
  last two, the next sign-in request sends a new link.
- `guardian.action_review.completed` is each recorded Guardian decision, with
  `app.guardian.decision`, `app.guardian.rule`, `app.guardian.effect`,
  `gen_ai.tool.name`, and `gen_ai.tool.call.id`. It keeps no reason text.

## Domains

| Symptom                              | Events and spans                                                                                     | Owner                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Webhook not routed                   | `webhook.*`, `slack.event.*`, span `slack.message.ingress`                                           | `chat/ingress/slack-webhook.ts`                                 |
| Queued but late, repeated, or no-op  | `conversation.queue.*`, `conversation.work.*`, spans `queue.publish`, `queue.process`, `app.worker.outcome` on `queue.process` (a core wake adds `waiting` and `stopped`) | `chat/task-execution/`, `turn-steps/consumer.ts` |
| No final Slack reply                 | `agent.turn.*`, `slack.thread.post.failed`, `slack.action.*`, spans `chat.turn`, `chat.reply`        | `chat/providers/slack/`                                         |
| Timeout, empty answer, bad reasoning | `agent.turn.*`, spans `gen_ai.invoke_agent`, `agent.step`, `gen_ai.chat`, `agent.step.prepare`       | `chat/agent/`, `turn-steps/step-telemetry.ts`                   |
| Gated Turn sent nothing              | `app.turn.answer` on `agent.message.generated`, `agent.turn.answer.*`                                | `turn-records/turn-result.ts`                                |
| Slow or wrong action review          | `guardian.action_review.*`, span `guardian.action_review`, `app.guardian.*` on `gen_ai.execute_tool` | `chat/guardian/gate.ts`                                         |
| Tool, MCP, or sandbox failure        | `agent.tool_call.failed`, `mcp.*`, `sandbox.*`, spans `gen_ai.execute_tool` (`error.type`, `app.tool_error.reason`: the `reason` code of a tool input error, such as a plugin redirect's code or `plugin_redirect`, else `unspecified`), `sandbox.*`, `bash` | `chat/tool-support/`, `chat/sandbox/`                           |
| Artifact tool slow or failed | spans `artifact.step` (`app.artifact.step`: `clone`, `fetch`, `merge`, `install`, `scaffold`, `check`, `commit`, `draft`, `push`, `build`; `process.exit.code`), and on `gen_ai.execute_tool`: `app.artifact.default_branch_merge` (`merged`, `up_to_date`) and `app.tool_error.reason` (`artifact_*`) | `artifacts/checkout.ts` |
| Draft build slow, missing, or failed | span `artifact.draft_build` (`app.artifact.slug`; `app.artifact.draft_build.outcome`: `built`, `unchanged`, `unsupported`, `build_failed`, `changed_during_build`, `superseded`, `failed`; `app.artifact.draft_build.files`, `app.artifact.draft_build.uploaded_files`) around the `artifact.step` span `build`, `artifact.draft_build.failed` (exception; a failed build is not one) | `artifacts/draft-builds.ts` |
| Dev preview Publish slow or failed | span `artifact.publish_job` (`app.artifact.slug`, `app.artifact.publish.outcome`: `published`, `failed`; `app.tool_error.reason`; `app.artifact.publish.queue_wait_ms` from the queued message to the job start; `app.queue.delivery_count`) around the `artifact.step` spans (`clone`, then the publish steps), `artifact.publish_job.failed` (exception; a failed check or build is not one), `artifact.publish_job.rejected`, `artifact.publish_job.sandbox_stop_failed` | `artifacts/publish-job.ts` |
| Core tool call skipped or failed     | `app.tool_call.outcome` on `gen_ai.execute_tool` (`completed`, `failed`, `aborted`, `not_found`, `invalid_arguments`, `replay_skipped`, `truncated`, `dangling_skipped`, `replaced`, `timed_out`, `not_started`, `skipped_after_wait`, `skipped_after_failure`, `skipped_after_deadline`) | `core/turn/step.ts` |
| Core Turn stopped at its spend or tool-call limit | `agent.turn.limit.exceeded` (exception; `app.ai.cost.total_usd`, `app.ai.tool_call_count`, `app.turn.id`) | `turn-steps/limits.ts` |
| Core step stopped at the invocation deadline | `turn.step.deadline_reached` (warning; `app.turn.id`) | `core/turn/advance.ts` |
| Core wake, Turn-ended, Turn-settled or delivery retry message refused | `turn.wake.queue_message.rejected`, `turn.ended.queue_message.rejected`, `turn.settled.queue_message.rejected`, `delivery.retry.queue_message.rejected` (warnings; bad or expired signature) | `core/turn/wake.ts`, `core/turn/ended.ts`, `turn-steps/turn-settled.ts`, `delivery/retry.ts` |
| Core Turn, input or reply stuck after a lost queue message | `turn.sweep.requeued` (warning; `app.turn.sweep.reason` `queued_lost`, `lease_expired`, `input_unplaced`, `end_unpublished` or `end_unhandled`, `app.turn.sweep.stalled_ms`), metric `turn.sweep.requeued`, spans `turn.sweep` and `delivery.sweep`, `turn.sweep.failed`, `turn.stop.reconcile.failed`, `turn.stop.wake.failed` | `core/turn/sweep.ts`, `delivery/sweep.ts` |
| Core Turn failed on each try | `conversation.work.dead_lettered` (warning; one per input; `app.inbound.attempt_count` is the claims of the last step) | `turn-records/turn-logs.ts` |
| Core Turn started or ended, in development only | `agent.turn.started`, `agent.turn.completed`, `agent.turn.failed` | `turn-records/turn-logs.ts` |
| Core Turn wait ended late or never resumed | `app.turn.sweep.wait_expired` on span `turn.sweep`; the Turn ends `cancelled` with end reason `wait_expired` | `core/turn/wait.ts`, `core/turn/sweep.ts` |
| Model called an unknown tool name    | `app.tool_name_miss.suggestion_count` on `gen_ai.execute_tool` (`executeTool`, `codemode`)           | `chat/tool-support/tool-name-suggestions.ts`                    |
| Code Mode script slow or failed      | `app.codemode.*` on `gen_ai.execute_tool` (`codemode`), nested `gen_ai.execute_tool` spans           | `chat/codemode/telemetry.ts`                                    |
| Timer chain wakes with no reply      | `app.timer.quiet_wakes` (quiet wakes before this one in the chain) and `app.timer.backoff_ms` (delay added to the request) on `gen_ai.execute_tool` (`watchTimer`); a refused timer has `app.tool_error.reason` `timer_quiet_wake_limit` | `chat/tools/watch-timer.ts` |
| Tool search found the wrong tools    | `app.tool_search.*` on `gen_ai.execute_tool` (`searchTools`), also in private Conversations; `tool_search.rerank.failed`. See [Tool search quality](#tool-search-quality) | `chat/tool-runtime/catalog-search-decision.ts`, `chat/tools/search-tools.ts` |
| History search slow or missed      | `app.event_search.*` on `gen_ai.execute_tool` (`searchThreadEvents`)                           | `conversations/event-search.ts`                            |
| History search results crowded      | `app.event_search.{result,top5}.<kind>.count`, `app.event_search.{result,top5}.current_turn.count`   | `conversations/event-search.ts`                            |
| History search floor per result     | `app.event_search.meaning.candidates` (`seq:distance` pairs), `app.event_search.conversation.id`     | `conversations/event-search.ts`                            |
| Conversation search lost meaning    | span `conversation_embeddings.backfill`, `app.conversation_embeddings.backfill.*`                    | `conversations/embedding-backfill.ts`                      |
| Related conversations missing/noisy | span `plugin.hook userPrompt` (`related-conversations`), `app.related-conversations.*`, `related_conversations_provider_failed`, `plugin.user_prompt.hook.failed` | `chat/related-conversations/find.ts` |
| History search index behind         | span `event_search.index`, `app.event_search.index.*`, `plugin.heartbeat.failed` (`event-search`)    | `conversations/event-embedding.ts`                         |
| Tool calls ran one at a time         | `app.tool_batch.*` on `gen_ai.invoke_agent` (a core Turn: on each tool batch's `agent.step`) | `chat/agent/tool-batch.ts`, `turn-steps/step-telemetry.ts` |
| Agent waited or polled in bash      | `app.tool_error.reason` on `gen_ai.execute_tool` (`bash`) for a refused command: `bash_sleep` and `bash_poll_loop` from `bash-waits`; `gh_run_watch`, `gh_pr_checks_watch` and `gh_poll_loop` from `github`. `app.sandbox.allow_wait` on `bash` when the agent set `allow_wait` | `chat/bash-waits/`, `junior-github/src/wait-command.ts`, `chat/sandbox/sandbox.ts` |
| Sandbox command short on CPU or memory | `app.sandbox.cpu.*`, `app.sandbox.memory.*`, `app.sandbox.session.id` on `bash` | `chat/sandbox/command-resources.ts` |
| Sandbox work at risk when it stops | span `sandbox.work_state` at the end of each wake that used a sandbox: `app.sandbox.work_state` (`none`, `clean`, `dirty`, `unknown`), `app.sandbox.work_state.repos`, `.dirty_repos` (uncommitted changes), `.unpushed_repos` (HEAD on no remote branch), `app.sandbox.persistent` (the sandbox keeps its files when it stops: set at the first `dirty`, then never cleared), `app.sandbox.session.id` | `chat/sandbox/work-state.ts`, `chat/sandbox/session.ts` |
| Automation did not run or post       | `scheduled_automation.*`, `scheduled_automations.heartbeat.*`, `automation.blocked_notice.failed`    | `automations/schedules/`                                   |
| ACP client cannot connect | `acp.initialize.rejected` (warning; `app.acp.client_name`, `app.acp.requested_protocol_version`, `rpc.response.status_code`, `error.message`) | `api/acp/route.ts` |
| Paused Turn did not resume           | `agent.dispatch.lost_lease`, span `turn.state.finish`, `app.turn.checkpoint.rejected`                | `chat/task-execution/`                                          |
| Inbox item change not delivered     | `inbox_item.*`, span `inbox_item.deliver`                                                          | `inbox/`                                            |
| Auth parked or resume failed         | `sandbox.egress.credential.*`, `oauth.*`, `mcp.oauth_callback.failed`            | `chat/oauth-flow.ts`, `chat/slack/oauth-private-delivery.ts`, `handlers/` |
| Egress denied, challenged, or missed | `sandbox.egress.policy.denied`, `sandbox.egress.challenged`, `sandbox.egress.auth_signal.missing`    | `chat/sandbox/sandbox.ts`                                       |
| Workload identity mint failed        | span `credential.workload_identity.mint`, `sandbox.egress.credential.unavailable`                    | `chat/plugins/auth/workload-identity.ts`                         |
| Skill or plugin missing              | `startup.discovery.completed`, `plugin.*`, `skill.*`, span `plugin.hook`                             | `chat/plugins/`                                                 |
| Memory recall slow, empty, or noisy  | `app.memory.recall.*` on `plugin.hook` (`userPrompt`), span `gen_ai.decide`                          | `chat/memory/`                                                  |
| Prompt history read slow             | span `plugin.prompt_history.load`, `app.prompt_history.{row,context}.count`                          | `chat/plugin-hooks/prompt-history.ts`                                |
| MCP tool called from a `params` preview | `app.mcp.call.schema_missing` (`1`: no search in the Turn returned its full schema; `avg` is the share) on `gen_ai.execute_tool` (`callMcpTool`, the name in telemetry of an `executeTool` call to an MCP tool) | `chat/tools/skill/call-mcp-tool.ts` |
| Call or tool list of the MCP gateway failed | `mcp_gateway.request.failed` (exception; `app.mcp.client_id`) | `mcp-gateway/route.ts` |
| Attachment or web search failure     | `attachment.*`, `image.attachment.*`, `gen_ai.execute_tool` (`webSearch`)    | `turn-steps/vision-context.ts`                                  |
| Slow first use of a large Slack file | span `attachment.store` (`file.size`, `app.attachment.source.provider`)                              | `chat/attachments/download.ts`                                  |
| Transcription failed or costly       | span `gen_ai.transcription`, `app.transcription.*`, `ai.transcription.failed`, `tool.transcript.write.failed` | `chat/pi/transcription.ts`, `chat/tools/transcribe-audio.ts`                                |
| AI SDK call failed or costly         | spans `gen_ai.chat`, `gen_ai.embeddings`, `gen_ai.decide`; `gen_ai.cost.*` from AI Gateway on `gen_ai.chat`, `app.cost.*` on `gen_ai.embeddings` and `gen_ai.decide`. Sum model spend over `gen_ai.chat`, not `gen_ai.invoke_agent`, which is one span per Turn | `chat/pi/client.ts`, `chat/pi/chat-span.ts` |
| Model request slow before gateway    | `app.ai.http.*`, `app.ai.event_loop.utilization` on `gen_ai.chat`                                    | `chat/pi/gateway-request-timing.ts`                             |
| Prompt cache reset between calls     | `app.ai.request.*` hashes, `gen_ai.usage.cache_*` on `gen_ai.chat`                                   | `chat/pi/request-prefix-attributes.ts`                          |
| Cache miss after a provider switch   | `app.ai.gateway.*` routing (provider, attempts, affinity) on `gen_ai.chat`; `app.ai.gateway.sticky_provider` when a request stays on its history's provider, `app.ai.gateway.sticky_fallback` on its retry to any provider | `chat/pi/gateway-routing-attributes.ts`, `chat/pi/kept-system-prompt.ts` |
| Cache warmup cost or misses          | spans `cache_warming.warmup`, `cache_warming.backfill`, `app.cache_warming.*`                        | `chat/cache-warming/warmup.ts`                                  |
| Idle period with no warmup           | `cache_warming.snapshot.*` log and metrics, `app.cache_warming.snapshot_*` on `cache_warming.warmup` | `chat/cache-warming/warmup.ts`                                  |
| Idle period outcomes or breaker      | metrics `cache_warming.idle_period.saved_usd` (`app.cache_warming.idle_outcome`), `cache_warming.breaker` (`app.cache_warming.breaker_event`) | `chat/cache-warming/savings.ts`, `chat/cache-warming/request.ts` |
| Slow or failed context compaction    | span `agent.context_compaction`, `app.compaction.*`, `app.turn.compaction_wait_ms` on `chat.turn`    | `chat/compaction/context-compaction-*.ts`                         |
| Context distillation cost or recall  | span `agent.context_compaction`, mode `background`: `app.distillation.outcome` (`written` or `failed`), `app.distillation.segments_written`, `app.distillation.segments_merged`, `app.distillation.ids_replaced`, `app.distillation.worker_cost_micro_usd`. On an applied swap: `app.compaction.reason` (`distillation` or `capacity`), `app.compaction.input.estimate`, `app.compaction.replacement.estimate`, `app.distillation.replacement.*` (distilled and raw tokens, segments kept and merged) | `chat/distillation/`, `chat/compaction/context-compaction-swap.ts` |
| Thread context too big or missing    | `app.thread_context.*` on `chat.reply` or `chat.turn` (core: `agent.step.prepare`)                   | `turn-steps/thread-context-text.ts`                                  |
| Table growth or size                 | `db.table.rows`, `db.table.size` gauges by `db.collection.name`, `db.table_size.failed`              | `db/table-size.ts`                                              |
| Index-only scan reads the heap       | `db.index.heap_fetches` / `db.index.tuples_read` gauges by `db.collection.name` and `app.db.index.name`; totals since the stats reset, so compare the change between reports | `db/table-size.ts` |
| Provider rate limit spent           | `http.response.header.x-ratelimit-{used,remaining,reset,resource,limit}` on `http.client` spans; group by `x-ratelimit-reset` for one budget window | `instrumentation.ts` |
| Slow or failing SQL                  | automatic `db` spans; group by `db.query.text`; `app.db.transport`                                   | `db/neon.ts`                                                    |
| Push notification missing or late    | `notification.*`, spans `plugin.task` (`notifyReply`, `notifyFailedTurn`, `startLiveActivities`, `updateLiveActivities`), `conversation.plugin.turn_started_task.failed`, `conversation.plugin.turn_ended_task.failed`, `notification.inbox_item.push`, `notification.push.send` | `chat/notifications/`                                           |
| Started plugin task retried or failed | span `plugin.task` (`app.plugin.task.attempt` is the queue delivery), `plugin.task.failed` | `chat/plugin-hooks/started-task-runner.ts` |
| Dashboard page or API slow           | `pageload`, `navigation`, `ui.render`, `deserialize`, `serialize`, `function` spans                  | `packages/junior-dashboard/src/client/sentry.ts`, `operations/http.ts` |
| Dashboard report stale or slow      | spans `cache.get` (`cache.hit`, `cache.key`, `cache.item_size`, `app.cache.stale`, `app.cache.age_ms`), `cache.refresh` | `reporting/cached-report.ts`                                          |
| Dashboard feed response too big     | `app.api.response.field_chars.*`, `app.conversation_feed.{rows,threads,waiting_rows}` on `serialize`; `conversation_feed.*` metrics | `conversations/feed-response.ts` |
| Dashboard request failed in browser | browser `http.client` with `span.status:error`; a request that the page aborted has `span.status:ok` and no `http.response.status_code` | `packages/junior-dashboard/src/client/sentry.ts` |
| Installed app vs. browser tab       | `app.dashboard.display_mode` (`standalone`, `browser`) on every browser span                        | `packages/junior-dashboard/src/client/sentry.ts`                |
| Dashboard page failed to load       | browser span `Page failed to load` (`ui.render`); its parent span names the route                   | `packages/junior-dashboard/src/client/RouteErrorBoundary.tsx`   |
| Dashboard feedback by topic         | `app.feedback.topic` (`agent`, `new_ui`)                                                            | `packages/junior-dashboard/src/client/sentry.ts`                |
| Catch-up offered but not asked      | browser span `Catch-up offered` (`ui.render`) vs. `http.server` `POST /api/threads/:threadId/catch-up` (`user.id`) | `packages/junior-dashboard/src/client/sentry.ts`, `chat/catch-up/operations.ts` |

## Trace Shape

- `slack.message.ingress` records sender, team, and `app.slack.membership`
  before membership checks, never message text, names, or emails.
- On `queue.*` spans, `messaging.*` describes the Vercel Queue, not Slack.
  `queue.process` starts a new trace.
- Each wake of a core Turn has its own trace, and can run several steps. Its
  `queue.process` links to the `queue.publish` that sent it. Find all steps by
  `app.turn.id`. Its span is named `queue.process`.
- A core wake's `queue.process` has the `app.turn.id` of the last Turn that it
  claimed. Its `app.worker.outcome` is `stopped` when a stop ended the lease of
  the step, and `lost_lease` for every other lost lease, such as a takeover.
- A core wake has one `gen_ai.invoke_agent` span under `queue.process` for
  each Turn that it claims, with `app.turn.resumed` and, at its end,
  `app.turn.step_count`. A Turn that runs in several wakes has one in each.
  Its steps run in `agent.step` spans under it, with `app.turn.step_seq`. A
  step is one model request, with `agent.step.prepare` before `gen_ai.chat`,
  or one tool batch. Every span and log in a step has `app.turn.id`. Find a core
  Turn's model spans by `app.turn.id`, not by the trace of its `chat.turn`.
  `piAiIntegration` records each `gen_ai.chat` (`auto.ai.pi_ai`).
- A core step builds its tools in `agent.step.tools`, which has
  `mcp.restore`. Its sandbox stays open for the Turn's later steps in the wake.
  Core's `agent.step.prepare` builds the prompt of each model request.
- `chat.turn` continues the trace of its oldest input and links to the
  others and to `queue.process`. An Event Turn is a child of `queue.process`.
- A core Turn gets one `chat.turn` when it ends, with `app.turn.id` and
  `app.turn.input_count`, in its own trace with a link to the span that ended
  it. `app.turn.delivery_lag_ms` is the time from its oldest input's send to
  ingress. It is left out when it is negative, or when the input has no
  received time. It runs from the first claim to the end, so it includes the Turn's
  waits, such as for a sign-in, but not its time in the queue. A core
  Turn whose first input came from Slack also gets one `chat.reply` with the
  same times. A Turn that ended before its first claim has neither.
  `app.turn.wait_ms` is the time from ingress of the oldest input to the first
  claim. The Turn's `duration_ms` metric leaves out waits.
  Core runs compaction in its own step, so its `chat.turn` has no
  `app.turn.compaction_wait_ms` or `app.turn.compaction_swap_wait_ms`, and its
  `gen_ai.chat` has no `app.compaction.next_input.*`.
- On core, `slack.thread.post.failed` is a warning, and the error report is
  `turn.delivery.failed`. Core has no paused runs: it runs each step from the
  stored Turn.
- A Slack Turn queues its plugin tasks, so each `plugin.task` is in its own
  trace. Find it by `gen_ai.conversation.id`.
- For the sandbox cost of a Turn, add only the top-level `sandbox.*` spans
  under its `chat.turn`. For a core Turn, add the `sandbox.*` spans with its
  `app.turn.id` whose parent is not a `sandbox.*` span.
- A `bash` span of a command that ran for 1 second or more has the sandbox's
  cgroup v2 counters for the command: `app.sandbox.cpu.usage_ms`,
  `app.sandbox.cpu.utilization` (0 to 1 of `app.sandbox.cpu.count` vCPUs),
  `app.sandbox.cpu.pressure_ms` (time runnable tasks waited for a CPU),
  `app.sandbox.cpu.throttled_ms` and `app.sandbox.memory.pressure_ms`. It also
  has `app.sandbox.memory.peak_bytes` (peak since the sandbox started, page
  cache included), `app.sandbox.memory.anon_bytes` (in use at the end, without
  page cache) and `app.sandbox.memory.limit_bytes`. The counters cover the
  whole sandbox, so background processes count too. `app.sandbox.session.id`
  is the provider's session id, such as Vercel's `sandboxSessionId`.
- A `db` span with `app.db.transport: http` ran over Neon's HTTP endpoint. One
  without it ran on a WebSocket client. `db.query.text` keeps placeholders.
- Server spans and errors keep no URL query strings, fragments, request
  bodies, or credential headers. Sandbox egress paths show `<token>`.
- On `gen_ai.execute_tool`, `gen_ai.tool.call.result.size_chars` is the size
  of the result's `details` JSON. `app.tool_call.result.model_chars` is the
  size of the text that the model reads, after the result cap and nudges. Use
  it for the model input of tool results.
- A reviewed `gen_ai.execute_tool` span has `app.guardian.decision` and,
  when a rule blocked the action, `app.guardian.rule`. When the review model
  decided, `app.guardian.effect` is what it judged the action changes
  (`read`, `sandbox`, or `outside`).
- `guardian.action_review` has `app.guardian.proposal.chars` (the proposal
  JSON that the size limit counts) and, when a review's model call aborts,
  `app.guardian.review.aborted_by` (`timeout` or `run`). The span covers one
  batch, so a Code Mode batch of several actions keeps the last value.
- `vercelAIIntegration` records structured output and web search as a
  `gen_ai.invoke_agent` span named after the prompt, with a
  `gen_ai.generate_content` child for each model request. `sentry.origin:
  auto.ai.vercelai` tells them from Junior agent spans.
- `piAiIntegration` and `vercelAIIntegration` record prompts, responses,
  tool definitions, and embedding inputs only in public Conversations, and
  not for cache warmups.
- `gen_ai.transcription` has the AI Gateway generation id in
  `gen_ai.response.id`. It and `ai.transcription.failed` keep no signed URL
  and no transcript text.

## Dashboard Load

The dashboard's load metrics are two browser `ui.render` spans. Each starts
with the open `pageload` or `navigation` span and ends at the first render of
the page's main content with data.

| Span name                       | Page         |
| ------------------------------- | ------------ |
| `Conversation transcript shown` | Conversation |
| `Inbox list shown`              | Inbox        |

- `app.dashboard.load` is `pageload` or `navigation`.
- A `pageload` or `navigation` span ends only after every request on the page
  goes idle, side panels and polls included. Its duration overstates the load
  time. Use the spans above.

```text
dataset=spans query='span.op:ui.render span.name:"Inbox list shown"'
fields=tags[app.dashboard.load],p50(span.duration),p95(span.duration),count()
```

## Response Size

| Attribute                      | Span                                | Measures                                       | Set in                                           |
| ------------------------------ | ----------------------------------- | ---------------------------------------------- | ------------------------------------------------ |
| `app.api.response.chars`       | `serialize` (`Write API response`)  | JSON body length in UTF-16 chars, uncompressed | `operations/http.ts`                                    |
| `app.dashboard.response.chars` | `deserialize` (`Read API response`) | the same, as the browser read it               | `packages/junior-dashboard/src/client/sentry.ts` |
| `http.response.body.size`      | browser `http.client`               | body bytes on the wire, compressed             | `packages/junior-dashboard/src/client/sentry.ts` |

- Vercel compresses responses at the edge, so only the browser sees the
  compressed size.
- `deserialize` spans exist only while a pageload or navigation is open.
  Fetch spans get `http.response.body.size` at all times, polls included.
  A fetch span without it got no resource timing entry before it ended.

Largest dashboard API responses, by server route.

```text
dataset=spans query='span.op:serialize has:tags[app.api.response.chars,number]'
fields=transaction,max(tags[app.api.response.chars,number]),p95(tags[app.api.response.chars,number]),count()
sort=-max(tags[app.api.response.chars,number])
```

Compressed size in the browser. Use `tags[app.dashboard.response.chars,number]`
on `span.op:deserialize` for the browser chars.

```text
dataset=spans query='span.op:http.client has:tags[http.response.body.size,number]'
fields=url.full,max(tags[http.response.body.size,number]),p95(tags[http.response.body.size,number]),count()
sort=-max(tags[http.response.body.size,number])
```

## Query Recipes

A numeric `app.*` attribute needs the `tags[<key>,number]` form in queries.

Conversation timeline from a Slack thread, footer link, or conversation ID.

```text
dataset=spans query='gen_ai.conversation.id:"<conversation_id>"'
fields=timestamp,trace,span.op,span.description,span.duration,error.type
sort=-timestamp
```

Conversation or trace log history. Use `trace_id:"<trace_id>"` for a trace.

```text
dataset=logs query='gen_ai.conversation.id:"<conversation_id>"'
fields=timestamp,level,event.name,trace_id,sentry.trace.parent_span_id,error.type,exception.message
sort=timestamp
```

Recent failed or timed-out agent runs.

```text
dataset=logs query='event.name:agent.turn.timed_out OR event.name:agent.turn.execution.failed OR event.name:agent.turn.provider_error'
fields=timestamp,event.name,trace_id,gen_ai.conversation.id,gen_ai.request.model,error.type
sort=-timestamp
```

Tool failures or slow tool calls. Code Mode nested calls also match.

```text
dataset=spans query='span.op:gen_ai.execute_tool gen_ai.tool.name:"<tool_name>"'
fields=timestamp,trace,span.duration,gen_ai.conversation.id,gen_ai.tool.call.result.size,error.type
sort=-timestamp
```

### Tool search quality

`app.tool_search.rerank.outcome` says how a `searchTools` query was answered:

- `picked`: the decision model chose a tool.
- `none`: the model said that no tool fits. The closest tools were returned with
  a note that says so.
- `fallback`: the model call failed, so the keyword ranking was returned.
  `tool_search.rerank.failed` has the reason. A prompt over the model's token
  limit gives `error.type:invalid_request`.

It is not set for an exact tool name or ID
(`app.tool_search.query.exact_tool_name`) or a list without a query.
`app.tool_search.rerank.candidate.count` is the number of tools, skills, and
MCP providers that the model chose from. It is 254 when the option limit cut the
list. `app.tool_search.rerank.candidate.trimmed_count` is how many of them had
their text cut to fit the token limit of the model. The `*tool_name*` attributes
hold the name of a tool, or the ID of a skill (`skill:<name>`) or MCP provider
(`mcp:<provider>`).

Share of each outcome, and its latency, by catalog size.

```text
dataset=spans query='gen_ai.tool.name:searchTools has:app.tool_search.rerank.outcome'
fields=app.tool_search.rerank.outcome,app.tool_search.source,tags[app.tool_search.rerank.candidate.count,number],count(),p50(tags[app.tool_search.rerank_ms,number]),p95(tags[app.tool_search.rerank_ms,number])
sort=-count()
```

Searches where the model said that no tool fits although one tool led the
keyword ranking clearly. The model may have missed that tool.

```text
dataset=spans query='gen_ai.tool.name:searchTools app.tool_search.rerank.outcome:none app.tool_search.keyword.clear:true'
fields=timestamp,app.turn.id,app.tool_search.source,app.tool_search.keyword.first_tool_name,tags[app.tool_search.rerank.none_probability,number]
sort=-timestamp
```

What the agent did after a search, in one Turn. A `none` before a call to one of
its tools is likely a wrong `none`. A tool that ran through `executeTool` has
its own name in `gen_ai.tool.name`, and its place in
`app.tool_search.result.tool_names` is its rank.

```text
dataset=spans query='span.op:gen_ai.execute_tool app.turn.id:"<turn_id>"'
fields=timestamp,gen_ai.tool.name,app.tool_search.rerank.outcome,app.tool_search.result.tool_names
sort=timestamp
```

Searches where the model was unsure or did not agree with the keyword ranking.
Compare `app.tool_search.result.tool_names` with
`app.tool_search.keyword.first_tool_name`. Then open the Conversation timeline:
a tool call that is not in the result, or a second search, means that the
result was wrong.

```text
dataset=spans query='gen_ai.tool.name:searchTools tags[app.tool_search.rerank.none_probability,number]:>0.2'
fields=timestamp,gen_ai.conversation.id,app.tool_search.rerank.outcome,app.tool_search.result.tool_names,app.tool_search.keyword.first_tool_name,tags[app.tool_search.rerank.choice_probability,number],tags[app.tool_search.rerank.none_probability,number]
sort=-timestamp
```

Slack delivery failures after the agent turn ran.

```text
dataset=logs query='event.name:slack.thread.post.failed app.slack.error_code:*'
fields=timestamp,gen_ai.conversation.id,messaging.destination.name,app.slack.reply_stage,app.slack.error_code,app.slack.api_error
sort=-timestamp
```

Scheduled automation lifecycle by task id.

```text
dataset=logs query='app.task.id:"<task_id>"'
fields=timestamp,event.name,app.task.run.id,app.dispatch.id,app.task.schedule.kind,app.task.status,messaging.destination.name
sort=timestamp
```

Provider egress decisions, with whose authority they used.

```text
dataset=logs query='has:app.egress.policy.decision'
fields=timestamp,event.name,app.egress.policy.decision,app.sandbox.egress.policy.reason,user.id,app.actor.type,app.credential.account,app.source.kind,app.task.id,app.provider.name,http.request.method,server.address,url.path
sort=-timestamp
```

## Configuration

| Setting                     | Controls                 | Default                                             |
| --------------------------- | ------------------------ | --------------------------------------------------- |
| `SENTRY_DSN`                | Sentry ingestion         | disabled                                            |
| `SENTRY_ENVIRONMENT`        | Sentry environment       | `VERCEL_ENV` or `NODE_ENV`                          |
| `SENTRY_RELEASE`            | Sentry release           | `<Junior version>+<VERCEL_GIT_COMMIT_SHA>`          |
| `SENTRY_ENABLE_LOGS`        | structured logs          | true when `SENTRY_DSN` or `SENTRY_SPOTLIGHT` is set |
| `SENTRY_TRACES_SAMPLE_RATE` | traces                   | `1`                                                 |
| `SENTRY_ORG_SLUG`           | Slack footer trace links, System page cache health | unset                                               |
| `SENTRY_READ_TOKEN`         | System page cache health reads of the `SENTRY_DSN` project | unset                                     |
| `JUNIOR_LOG_FORMAT`         | console format           | compact unless `structured`                         |
