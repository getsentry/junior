# GitHub Actions Eval Setup

Use this when you want PR evals to run in GitHub Actions.

The workflow installs a pinned, checksum-verified `cloudflared` binary. Vercel Sandbox reaches the eval egress proxy of each behavioral and integration job through a Cloudflare Tunnel.

## Eval Tunnels

`scripts/eval-tunnel.mjs` gives each job one of 96 fixed hostnames, `<CLOUDFLARE_TUNNEL_SLOT_PREFIX><n>.<CLOUDFLARE_TUNNEL_BASE_DOMAIN>`, such as `junior-eval-slot-3.sentry.cool`. Each hostname has a proxied CNAME record that stays in the zone. A job leases a slot when it creates the tunnel `<prefix><n>--pr-<number>`. One pull request holds at most 8 slots, one for each of its eval jobs, so the old and new runs of one pull request do not take the slots of other pull requests. It then points the record at that tunnel and starts `cloudflared` with only the tunnel token. The release step deletes the tunnel. A slot tunnel older than 90 minutes lost its release, and the next job deletes it.

A new record can take minutes before Cloudflare serves it. So the first job that finds no slot records creates all of them and uses a Quick Tunnel. Jobs also use a Quick Tunnel while their slot record is less than 10 minutes old. The job also uses a Quick Tunnel when it has no Cloudflare credentials (such as on fork pull requests), when no slot is free, or when the slot does not answer within 90 seconds. The evals check the leased route without the Roach proxy, because `roach.json` lists only Quick Tunnel hosts in `noProxy`. They use a Quick Tunnel when the leased route does not reach the egress proxy. The release step writes the end of the `cloudflared` log to the job log.

The lease and release steps each write the time of every phase to the job summary and to a notice. The lease phases are `lease`, `configure`, `record`, `token`, and `route`. The release phases are `stop` and `delete`. Search the notices for `Eval tunnel lease` or `Eval tunnel release` to compare runs.

The jobs read:

- the secret `CLOUDFLARE_API_TOKEN`, with Cloudflare Tunnel Edit on the account and DNS Edit on the zone
- the variables `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, and `CLOUDFLARE_TUNNEL_BASE_DOMAIN`
- the variable `CLOUDFLARE_TUNNEL_SLOT_PREFIX`, such as `junior-eval-slot-`

Set the base domain to the zone apex. Universal SSL does not cover a hostname two levels under the apex.

Run the offline tests with `node --test packages/junior-evals/scripts/eval-tunnel.test.mjs`.

## Required Secrets

Recommended:

- `VERCEL_OIDC_TOKEN`

`VERCEL_OIDC_TOKEN` is enough for both model calls and Vercel Sandbox access in our eval workflow.

Optional fallback if you do not want to use OIDC:

- `AI_GATEWAY_API_KEY`
- `VERCEL_TOKEN`
- `VERCEL_TEAM_ID`
- `VERCEL_PROJECT_ID`

## Sentry Evals Reporting

Add an `evk_...` key from <https://evals.sentry.dev/settings/api-keys> as the
GitHub Actions repository secret `SENTRY_EVALS_API_KEY`. No GitHub Environment
is required. A missing key skips uploads, including on fork pull requests.

Each eval suite uploads one run after execution. Behavioral combines all
shards. Dataset names are `junior-behavioral`, `junior-guardian`, and
`junior-classifiers`. Integration tests are pass/fail, so they do not upload. The job summary links to the run.
Existing score gates and artifacts stay in place, including when tests fail.

`scripts/report.mjs` maps Vitest results to scores, errors, transcripts, duration,
usage metrics, and PR head metadata. It excludes runtime session logs and
intentional skips. `src/model-spans.ts` gives each case the usage of its
model calls, from the `gen_ai.chat` and `gen_ai.decide` spans that Junior
records: models, tokens, cache tokens, cost, call count, and call time. Judge
calls do not count.

When `SENTRY_DSN` is set, the spans also go to that project in the `evals`
environment, and each case links to its conversation there. The eval
workflows set it from the `SENTRY_DSN` secret. Spans go through the Roach
proxy of each test, so `roach.json` allows the `o1` ingest origins.

The Behavioral, Guardian, and classifier jobs run the evals under
`sentry local run`, so the SDK also sends each span to a local receiver.
`scripts/check-model-spans.mjs` compares those spans with the call count of
each case and writes the result to the job summary. It fails when the counts
differ or no model span arrived. Before it reads the usage of a case,
`src/model-spans.ts` waits up to 10 seconds for the model spans of that case
to end, so a call that ends after the case still counts. The job artifact keeps the spans
as `*-telemetry.ndjson`.

A harness error, a file failure, or an unfinished test becomes an error. A
harness that checks an exact result returns a wrong result to
`ExpectedResultJudge` instead of throwing it, so the case is a failure with
its output and usage. A crash before Vitest writes results has no remote
report.

Upload errors fail the step. Requests are not retried; rerunning the upload
creates a new run. The script prints the URL before uploading scenarios so a
partial run can be inspected.

From the repository root, with `SENTRY_EVALS_API_KEY` set:

```bash
node packages/junior-evals/scripts/report.mjs guardian packages/junior-evals/guardian-results.json
```

Run the offline contract tests with `node --test packages/junior-evals/scripts/report.test.mjs`.

## How To Get Them

### `VERCEL_OIDC_TOKEN`

From the repo root:

```bash
pnpm dlx vercel link
pnpm dlx vercel env pull
```

Then copy `VERCEL_OIDC_TOKEN` from `.env.local` into the GitHub repository secret `VERCEL_OIDC_TOKEN`.

This is the preferred path. It does not require `AI_GATEWAY_API_KEY`.

### Optional: token-based fallback

### `VERCEL_TOKEN`

1. Open Vercel account settings.
2. Create an access token.
3. Scope it to the team that owns the `junior` project.
4. Add it to GitHub as `VERCEL_TOKEN`.

### `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`

From the repo root:

```bash
pnpm dlx vercel link
cat .vercel/project.json
```

Use:

- `orgId` as `VERCEL_TEAM_ID`
- `projectId` as `VERCEL_PROJECT_ID`

Local link metadata lives in `.vercel/project.json`.

### `AI_GATEWAY_API_KEY`

Only needed for the token-based fallback above. Create an AI Gateway key in the Vercel dashboard and add it as `AI_GATEWAY_API_KEY`.

## Triggering Evals

Four independent workflows run evals. All use the display name `Evals`, with separate concurrency groups:

- `evals-behavioral.yml` runs Slack/agent evals
- `evals-integration.yml` runs system evals
- `evals-guardian.yml` runs isolated Guardian snapshots
- `evals-classifiers.yml` runs isolated classifier snapshots

On a pull request, a suite runs when its own eval files or harness changed, or when the PR has `trigger-evals-[domain]` or `trigger-evals`. A change to `packages/junior/src/chat/guardian/**`, or to a file that tells Guardian who can read a target, also runs the Guardian evals. Other product source outside `packages/junior-evals/**` does not run evals. Add the label when a change can move eval results, such as a prompt, tool, or classifier change.

Adding a trigger label fires immediately. If the label is already on the PR, future `synchronize` events still run the matching suite(s).

Every suite also runs on `main` once a day, and on demand with `workflow_dispatch`. These runs catch the regressions of pull requests that ran no evals. Behavioral, Guardian, and classifier runs report to Sentry Evals. Integration runs report only through their job results.

Guardian evals only need gateway credentials. Behavioral and integration evals still need gateway plus sandbox access.

## Verification

After adding secrets:

1. Push a commit to the PR, or add the matching `trigger-evals*` label.
2. Open the `Evals` workflow summary for the matching suite. Use its workflow file or job names to identify the suite.
3. Confirm its `*/select` job reports `will_run: true` and the required credentials as ready.
4. For behavioral runs, confirm each `behavioral / shard *` job has a shard summary, `behavioral / report` has the combined summary, and the `behavioral / score` Check Run shows the pass-rate gate title.
5. For integration runs, confirm the `integration / shard *` jobs completed. Any case miss fails those jobs hard.
6. For Guardian runs, confirm the `guardian / run` job summary published and the `guardian / score` Check Run shows the pass-rate title.

## Score-Based CI Gate

Behavioral, Guardian, and classifier evals publish a score check with a
baseline pass rate (`min-pass-rate`) and `below-minimum: neutral`. At or above
the baseline the check is green. Below it the check is neutral, and CI does
not fail. Integration evals have no baseline.

A pass rate can hide one danger that Guardian always lets through. When a
decision is more lenient than the Guardian eval accepts, the harness reviews
the action three more times. If all of those are too lenient, `guardian / run`
fails and names the case. An `ask` is too lenient for a `deny`, because a yes
would let the secret or the private record out. Roach replays the answer to a
request that it already has, so each of these reviews adds a space to the last
message to make a new request.

Behavioral shard jobs keep running after individual case failures so every shard can upload its Vitest JSON results and publish its own job summary. Then:

1. `behavioral / report` downloads all behavioral shard result files and publishes one combined `vitest-evals` summary (metric table, score distribution, quality misses)
2. the same step publishes a `behavioral / score` Check Run against the `EVAL_MIN_PASS_RATE` baseline, attached to the PR head SHA

Setup crashes, missing or empty result files, and test failures outside eval cases fail the job or the score check hard. A green workflow execution is not a passing score; inspect the score check.

Integration shards fail hard on any case miss.

If `sandbox_ready` is false, either `VERCEL_OIDC_TOKEN` is missing or the fallback token set is incomplete.

If `gateway_ready` is false while using the fallback path, either `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` is missing.
