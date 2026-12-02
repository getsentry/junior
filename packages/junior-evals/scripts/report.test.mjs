import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reportEvals } from "./report.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

async function workspace(t) {
  const root = await mkdtemp(path.join(packageRoot, ".report-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function captureApi(t, respond) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer evk_test");
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    const runs = requests.filter((request) =>
      request.url.endsWith("/api/runs"),
    );
    return (
      respond?.(requests) ??
      Response.json(
        url.endsWith("/api/comparisons")
          ? {
              id: "cmp-1",
              url: "https://evals.sentry.dev/getsentry/junior/comparisons/cmp-1",
            }
          : url.endsWith("/api/runs")
            ? {
                id: `run-${runs.length}`,
                url: `https://evals.sentry.dev/run/run-${runs.length}`,
                scenarios: [],
              }
            : { id: url.split("/")[5], reported: 1, total: 1 },
      )
    );
  });
  return requests;
}

async function reportFile(root, name = "results.json") {
  const file = path.join(root, name);
  await writeFile(
    file,
    JSON.stringify({
      startTime: 1700000000000,
      testResults: [
        {
          name: "/home/runner/work/junior/junior/packages/junior-evals/evals/guardian/review.eval.ts",
          status: "passed",
          message: "",
          assertionResults: [
            {
              fullName: "Review allows the action",
              status: "passed",
              failureMessages: [],
            },
          ],
        },
      ],
    }),
  );
  return file;
}

async function writePullRequestEvent(file) {
  await writeFile(
    file,
    JSON.stringify({
      pull_request: {
        number: 42,
        html_url: "https://github.com/getsentry/junior/pull/42",
        user: { login: "author" },
        head: { sha: "head-sha", ref: "feature" },
        base: { sha: "base-sha" },
      },
    }),
  );
}

function pullRequestEnv(event) {
  return {
    SENTRY_EVALS_API_KEY: "evk_test",
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event,
    GITHUB_REPOSITORY: "getsentry/junior",
    GITHUB_SHA: "merge-sha",
    GITHUB_ACTOR: "developer",
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2",
  };
}

test("uploads shards with scores, usage, failures, and PR metadata", async (t) => {
  const root = await workspace(t);
  const report = await reportFile(root);
  const artifact = JSON.parse(await readFile(report, "utf8"));
  const passed = artifact.testResults[0].assertionResults[0];
  passed.duration = 1500;
  passed.meta = {
    eval: {
      scores: [
        { name: "quality", score: 0.8, metadata: { rationale: "Good answer" } },
      ],
    },
    harness: {
      run: {
        output: { answer: "done" },
        session: {
          events: [{ type: "message", role: "user", content: "hello" }],
          metadata: { log_records: [{ message: "runtime diagnostic" }] },
        },
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          toolCalls: 2,
          metadata: {
            costUsd: 0.02,
            cachedInputTokens: 3,
            cacheCreationTokens: 1,
          },
        },
        errors: [],
      },
    },
  };
  artifact.testResults[0].assertionResults.push({
    fullName: "Review fails an assertion",
    status: "failed",
    failureMessages: ["expected allow, got deny"],
  });
  await writeFile(report, JSON.stringify(artifact));
  const second = await reportFile(root, "second.json");
  const shard = JSON.parse(await readFile(second, "utf8"));
  // The integration suite also runs the evals of the agent test fixture.
  shard.testResults[0].name = shard.testResults[0].name.replace(
    "evals/guardian/review.eval.ts",
    "src/fixture/history.eval.ts",
  );
  await writeFile(second, JSON.stringify(shard));
  const event = path.join(root, "event.json");
  const summary = path.join(root, "summary.md");
  await writePullRequestEvent(event);
  const requests = captureApi(t);
  const url = await reportEvals("behavioral", [report, second], {
    ...pullRequestEnv(event),
    GITHUB_STEP_SUMMARY: summary,
  });
  assert.equal(
    url,
    "https://evals.sentry.dev/getsentry/junior/comparisons/cmp-1",
  );
  assert.match(
    await readFile(summary, "utf8"),
    /\[behavioral\]\(https:\/\/evals.sentry.dev\/getsentry\/junior\/comparisons\/cmp-1\)/,
  );
  assert.deepEqual(requests[0], {
    url: "https://evals.sentry.dev/api/comparisons",
    body: { name: "PR #42", dataset: "junior-behavioral" },
  });
  assert.equal(requests[1].url, "https://evals.sentry.dev/api/runs");
  const created = requests[1].body;
  assert.equal(created.comparison_id, "cmp-1");
  assert.equal(created.dataset_name, "junior-behavioral");
  assert.equal(created.name, "junior behavioral / 123 / attempt 2");
  assert.equal(created.created_at, "2023-11-14T22:13:20.000Z");
  assert.equal(created.metadata.result_files, 2);
  assert.deepEqual(created.source, {
    trigger: "pull_request",
    actor: "developer",
    branch: "feature",
    sha: "head-sha",
    base_sha: "base-sha",
    pr_number: 42,
    pr_url: "https://github.com/getsentry/junior/pull/42",
    pr_author: "author",
    commit_url: "https://github.com/getsentry/junior/commit/head-sha",
    run_url: "https://github.com/getsentry/junior/actions/runs/123/attempts/2",
  });
  assert.deepEqual(
    created.scenarios.map(({ name }) => name),
    [
      "evals/guardian/review.eval.ts > Review allows the action",
      "evals/guardian/review.eval.ts > Review fails an assertion",
      "src/fixture/history.eval.ts > Review allows the action",
    ],
  );
  const uploaded = requests.slice(2).flatMap(({ url, body }) => {
    assert.equal(url, "https://evals.sentry.dev/api/runs/run-1/scenarios");
    assert.equal(body.run_id, "run-1");
    return body.scenarios;
  });
  assert.deepEqual(
    uploaded.map(({ status }) => status),
    ["passed", "failed", "passed"],
  );
  assert.deepEqual(
    uploaded.map(({ name }) => ({ name })),
    created.scenarios,
  );
  assert.deepEqual(uploaded[0].input, [
    { type: "message", role: "user", content: "hello" },
  ]);
  assert.deepEqual(uploaded[0].output.result, { answer: "done" });
  assert.deepEqual(uploaded[0].output.session.events, uploaded[0].input);
  assert.equal(uploaded[0].output.session.metadata, undefined);
  assert.deepEqual(uploaded[0].scores, [
    { name: "quality", score: 0.8, label: null, explanation: "Good answer" },
  ]);
  assert.deepEqual(uploaded[0].otel_metrics, {
    input_tokens: 10,
    output_tokens: 5,
    total_tokens: 15,
    tool_calls: 2,
    cost_usd: 0.02,
    cache_read_tokens: 3,
    cache_write_tokens: 1,
  });
  assert.equal(uploaded[0].duration_seconds, 1.5);
  assert.equal(uploaded[1].error, "expected allow, got deny");
});

test("registers the base run after the head run in the same comparison", async (t) => {
  const root = await workspace(t);
  const head = await reportFile(root);
  const base = await reportFile(root, "base.json");
  const event = path.join(root, "event.json");
  await writePullRequestEvent(event);
  const requests = captureApi(t);
  await reportEvals("guardian", [head], pullRequestEnv(event), [base]);
  assert.deepEqual(
    requests.map(({ url }) => url.replace("https://evals.sentry.dev", "")),
    [
      "/api/comparisons",
      "/api/runs",
      "/api/runs/run-1/scenarios",
      "/api/runs",
      "/api/runs/run-2/scenarios",
    ],
  );
  const baseRun = requests[3].body;
  assert.equal(baseRun.comparison_id, "cmp-1");
  assert.equal(baseRun.name, "junior guardian base / 123 / attempt 2");
  assert.equal(baseRun.source.sha, "base-sha");
  assert.equal(baseRun.source.base_sha, null);
  assert.equal(
    baseRun.source.commit_url,
    "https://github.com/getsentry/junior/commit/base-sha",
  );
});

test("skips an incomplete base", async (t) => {
  const root = await workspace(t);
  const head = await reportFile(root);
  const base = await reportFile(root, "base.json");
  const event = path.join(root, "event.json");
  await writePullRequestEvent(event);
  const requests = captureApi(t);
  await reportEvals("guardian", [head], pullRequestEnv(event), [
    base,
    path.join(root, "missing.json"),
  ]);
  assert.equal(
    requests.filter(({ url }) => url.endsWith("/api/runs")).length,
    1,
  );
});

test("reports file setup failures without turning skipped tests into passes", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  const report = JSON.parse(await readFile(file, "utf8"));
  report.testResults[0].status = "failed";
  report.testResults[0].message = "beforeAll failed";
  report.testResults[0].assertionResults[0].status = "skipped";
  report.testResults.push({
    name: "/home/runner/work/junior/junior/packages/junior-evals/evals/guardian/interrupted.eval.ts",
    status: "passed",
    message: "",
    assertionResults: [
      { fullName: "interrupted", status: "pending", failureMessages: [] },
    ],
  });
  await writeFile(file, JSON.stringify(report));
  const requests = captureApi(t);
  await reportEvals("guardian", [file], { SENTRY_EVALS_API_KEY: "evk_test" });
  assert.equal(requests[2].body.scenarios[0].status, "error");
  assert.match(requests[2].body.scenarios[0].error, /did not finish/);
  assert.deepEqual(requests[1].body.scenarios, [
    {
      name: "evals/guardian/review.eval.ts > [file error]",
      status: "error",
      input: null,
      error: "beforeAll failed",
      attributes: { file: "evals/guardian/review.eval.ts" },
    },
  ]);
});

test("does not contact the API without a key or with duplicate scenarios", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  const requests = captureApi(t);
  await reportEvals("guardian", ["missing.json"], {});
  await assert.rejects(
    reportEvals("guardian", [file, file], { SENTRY_EVALS_API_KEY: "evk_test" }),
    /Duplicate scenario names/,
  );
  assert.equal(requests.length, 0);
});

test("surfaces an upload failure without retrying or printing server content", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  const requests = captureApi(t, (requests) =>
    requests.length === 2
      ? new Response("sensitive server content", { status: 503 })
      : undefined,
  );
  await assert.rejects(
    reportEvals("guardian", [file], { SENTRY_EVALS_API_KEY: "evk_test" }),
    {
      message: "Sentry Evals POST /api/runs/run-1/scenarios failed (HTTP 503)",
    },
  );
  assert.equal(requests.length, 2);
});

test("rejects a silently ignored scenario", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  captureApi(t, (requests) =>
    requests.length === 2
      ? Response.json({ id: "run-1", reported: 0, total: 1 })
      : undefined,
  );
  await assert.rejects(
    reportEvals("guardian", [file], { SENTRY_EVALS_API_KEY: "evk_test" }),
    /did not accept scenario/,
  );
});
