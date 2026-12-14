---
name: hex
description: >
  Ask Hex's Threads agent data warehouse questions, read existing Hex threads,
  and read Hex projects and their cells. Use when someone asks a data question
  for Hex, shares a Hex thread or project link, or asks about saved Hex
  analysis. Do not use for Sentry product telemetry, Sentry feature-usage
  questions, or explicit requests to use Sentry telemetry when the Sentry skill
  is available.
---

# Hex

## Read an existing thread

Call `hex_getThread` with the thread link or ID. It does not ask Hex's agent anything. On `running`, read it again later.

Hex cannot continue a thread that someone started in the Hex app. For a follow-up on one, start a new thread with `hex_runQuery` and put the context from the old thread in the prompt.

## Ask a data question

Call `hex_runQuery`. Hex's agent picks tables and SQL from the prompt alone, and a vague prompt adds minutes of table exploration. Put these in one prompt:

- Every metric that the person needs. Each follow-up runs the whole agent again.
- The entity's identifier, such as an org slug or account ID, not only its name.
- Exact table and column names, when known.
- The time window, such as "for the last 28 days".
- The SQL itself, when the person gives it. Hex runs it as written.

On `timeout`, the thread still runs. Read it with `hex_getThread` and the returned `thread_id`. Do not start a new thread. Ask a follow-up with `thread_id` only when a requested data point is absent from the answer.

## Read projects

Find saved analysis with `search_projects`. Read a project with `get_project` and `list_cells`, a SQL cell's last result with `get_cell_output`, and a chart with `get_cell_image`.
